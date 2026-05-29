const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const session = require('express-session');
const mysql = require('mysql2');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Konfigurasi Session
app.use(session({
    secret: 'scu-radar-perfect-system-2026',
    resave: false,
    saveUninitialized: false,
    cookie: { secure: false, maxAge: 3600000 } // Sesi aktif 1 jam
}));

// Koneksi Database MySQL
const db = mysql.createConnection({
    host: '202.10.43.84',
    user: 'scun2656_adam',
    password: 'adam_scu22',
    database: 'scun2656_scuradar'
});

db.connect((err) => {
    if (err) console.error('❌ Database Error:', err.message);
    else console.log('✅ Sistem Terhubung ke Database MySQL XAMPP');
});

const API_URL = "https://api.scu.co.id/pkl/VesselList";
const TOKEN = "73ob73y64nt3n63n4mk4l1";

// --- ENDPOINT AUTH (LOGIN/LOGOUT) ---
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;
    
    if (!username || !password) {
        return res.status(400).json({ success: false, message: "Username dan password wajib diisi!" });
    }

    const sql = "SELECT * FROM users WHERE username = ? AND password = ?";
    db.query(sql, [username, password], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: "Error pada server database" });
        
        if (results.length > 0) {
            const user = results[0];
            req.session.user = { id: user.id, username: user.username, role: user.role };
            res.json({ success: true, role: user.role, username: user.username });
        } else {
            res.status(401).json({ success: false, message: "Username atau Password salah!" });
        }
    });
});

app.post('/api/logout', (req, res) => {
    req.session.destroy();
    res.json({ success: true });
});

// --- ENDPOINT LUPA KATA SANDI (METODE SIMPEL - TAMPIL DI LAYAR) ---
app.post('/api/forgot-password', (req, res) => {
    const { username } = req.body;
    if (!username) return res.status(400).json({ success: false, message: "Username wajib diisi!" });

    // 1. Cari user di database
    db.query("SELECT * FROM users WHERE username = ?", [username], (err, results) => {
        if (err) return res.status(500).json({ success: false, message: "Gagal memproses ke database." });
        
        if (results.length > 0) {
            const user = results[0];
            
            // 2. Generate Password Baru Acak (Contoh: SCU7492)
            const newPassword = "SCU" + Math.floor(1000 + Math.random() * 9000);

            // 3. Update password di database secara instan
            db.query("UPDATE users SET password = ? WHERE id = ?", [newPassword, user.id], (errUpdate) => {
                if (errUpdate) return res.status(500).json({ success: false, message: "Gagal mereset kata sandi di database." });

                // 4. Langsung tembak hasilnya ke layar UI
                res.json({ 
                    success: true, 
                    message: `BERHASIL!\nSistem telah mereset akun ${user.username}.\n\nPASSWORD BARU ANDA: ${newPassword}\n\nSilakan catat dan gunakan untuk login.` 
                });
            });
        } else {
            res.status(404).json({ success: false, message: "Username tidak ditemukan dalam sistem!" });
        }
    });
});

// --- ENDPOINT TARIK DATA KAPAL + DATA MERGING ---
app.get('/api/kapal', async (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "Unauthorized" });
    
    try {
        const response = await axios.post(`${API_URL}?mmsi=all`, {}, { headers: { 'Authorization': `Bearer ${TOKEN}` } });
        let rawShips = response.data.AIS;

        db.query("SELECT * FROM custom_destinations", (err, localUpdates) => {
            if (err) return res.json(rawShips);

            const updateMap = {};
            localUpdates.forEach(item => {
                updateMap[item.mmsi] = item.destination;
            });

            let mergedShips = rawShips.map(ship => {
                if (updateMap[ship.MMSI]) {
                    return {
                        ...ship,
                        DESTINATION: updateMap[ship.MMSI],
                        TIMESTAMP: ship.TIMESTAMP + " (MODIFIED LOCAL)"
                    };
                }
                return ship;
            });

            res.json(mergedShips);
        });

    } catch (error) { 
        res.status(500).json({ error: "Gagal menarik data satelit" }); 
    }
});

// --- ENDPOINT HISTORY ---
app.get('/api/history', (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "Unauthorized" });
    db.query("SELECT * FROM history_pelayaran ORDER BY timestamp DESC LIMIT 50", (err, results) => {
        if (err) return res.status(500).json({ error: "DB Error" });
        res.json(results);
    });
});

app.get('/api/history/:mmsi', (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "Unauthorized" });
    const mmsi = req.params.mmsi;
    db.query("SELECT * FROM history_pelayaran WHERE mmsi = ? ORDER BY timestamp DESC LIMIT 20", [mmsi], (err, results) => {
        if (err) return res.status(500).json({ error: "DB Error" });
        res.json(results);
    });
});

// --- ENDPOINT UPDATE TUJUAN KAPAL ---
app.post('/api/update-kapal', (req, res) => {
    if (!req.session.user) return res.status(401).send();
    const role = req.session.user.role;
    const username = req.session.user.username;
    
    if (role === 'operator' || role === 'nahkoda') {
        const { mmsi, tujuan } = req.body;
        
        const sql = `INSERT INTO custom_destinations (mmsi, destination, updated_by) 
                     VALUES (?, ?, ?) 
                     ON DUPLICATE KEY UPDATE destination = ?, updated_by = ?`;
                     
        db.query(sql, [mmsi, tujuan, username, tujuan, username], (err) => {
            if (err) return res.status(500).json({ success: false, message: "Gagal menyimpan ke database." });
            res.json({ success: true, message: `Tujuan kapal berhasil diperbarui menjadi: ${tujuan}` });
        });
    } else {
        res.status(403).json({ message: "Anda tidak memiliki akses update!" });
    }
});

// Fitur Auto-Logger otomatis berjalan di background setiap 10 menit
setInterval(async () => {
    try {
        const response = await axios.post(`${API_URL}?mmsi=all`, {}, { headers: { 'Authorization': `Bearer ${TOKEN}` } });
        const ships = response.data.AIS;
        ships.forEach(ship => {
            if(ship.LATITUDE && ship.LONGITUDE) {
                db.query(`INSERT INTO history_pelayaran (mmsi, vessel_name, lat, lon, speed) VALUES (?, ?, ?, ?, ?)`, 
                [ship.MMSI, ship.NAME, ship.LATITUDE, ship.LONGITUDE, ship.SPEED]);
            }
        });
        console.log(`✅ [AUTO-SYNC] Berhasil merekam jejak kapal.`);
    } catch (error) { console.error("❌ [AUTO-SYNC] Gagal:", error.message); }
}, 600000);

app.listen(PORT, () => console.log(`🚀 Radar System Online: http://localhost:${PORT}`));
