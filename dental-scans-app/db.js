const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');

const db = new sqlite3.Database('./dental_scans.sqlite');

// Initialize tables
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('TECHNICIAN','DENTIST'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS scans (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      patient_name TEXT NOT NULL,
      patient_id TEXT NOT NULL,
      scan_type TEXT NOT NULL,          -- e.g., RGB
      region TEXT NOT NULL,             -- Frontal / Upper Arch / Lower Arch
      image_url TEXT NOT NULL,
      uploaded_by INTEGER NOT NULL,     -- user id of technician
      uploaded_at TEXT NOT NULL,        -- ISO timestamp
      FOREIGN KEY(uploaded_by) REFERENCES users(id)
    )
  `);
});

// Seed two users (idempotent)
async function seedUsers() {
  const users = [
    { email: 'tech@example.com', password: 'Tech@123', role: 'TECHNICIAN' },
    { email: 'dentist@example.com', password: 'Dentist@123', role: 'DENTIST' },
  ];

  for (const u of users) {
    const password_hash = await bcrypt.hash(u.password, 10);
    db.run(
      `INSERT OR IGNORE INTO users (email, password_hash, role) VALUES (?,?,?)`,
      [u.email, password_hash, u.role]
    );
  }
}

module.exports = { db, seedUsers };
