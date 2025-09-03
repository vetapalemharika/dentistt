require('dotenv').config();
const express = require('express');
const path = require('path');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const streamifier = require('streamifier');
const axios = require('axios');
const PDFDocument = require('pdfkit');
const dayjs = require('dayjs');

const { db, seedUsers } = require('./db');
const cloudinary = require('./cloudinary');
const { authMiddleware, requireAuth, requireRole } = require('./auth');

const app = express();
const PORT = process.env.PORT || 3000;

// View & static
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use('/public', express.static(path.join(__dirname, 'public')));

// Body & cookies
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(cookieParser());
app.use(authMiddleware);

// Multer (memory) with type filter
const upload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (_, file, cb) => {
    const ok = ['image/jpeg', 'image/png'].includes(file.mimetype);
    cb(ok ? null : new Error('Only JPG/PNG allowed'), ok);
  },
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

// Home → redirect by role
app.get('/', (req, res) => {
  if (!req.user) return res.redirect('/login');
  if (req.user.role === 'TECHNICIAN') return res.redirect('/upload');
  if (req.user.role === 'DENTIST') return res.redirect('/scans');
  res.redirect('/login');
});

// Login pages
app.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { error: null });
});

app.post('/login', (req, res) => {
  const { email, password } = req.body;
  db.get(`SELECT * FROM users WHERE email = ?`, [email], async (err, user) => {
    if (err) return res.status(500).send('DB Error');
    if (!user) return res.status(401).render('login', { error: 'Invalid credentials' });

    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) return res.status(401).render('login', { error: 'Invalid credentials' });

    const token = jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET, {
      expiresIn: '2d'
    });

    res.cookie('token', token, { httpOnly: true, sameSite: 'lax' });
    res.redirect('/');
  });
});

app.get('/logout', (req, res) => {
  res.clearCookie('token');
  res.redirect('/login');
});

// Technician upload page
app.get('/upload', requireAuth, requireRole('TECHNICIAN'), (req, res) => {
  res.render('upload', { user: req.user, error: null, success: null });
});

// Handle upload
app.post(
  '/upload',
  requireAuth,
  requireRole('TECHNICIAN'),
  upload.single('scanImage'),
  async (req, res) => {
    try {
      const { patientName, patientId, scanType, region } = req.body;
      if (!req.file) {
        return res.status(400).render('upload', { user: req.user, error: 'Image is required', success: null });
      }

      // Upload to Cloudinary via stream
      const cloudUpload = () =>
        new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            { folder: 'dental-scans' },
            (err, result) => (err ? reject(err) : resolve(result))
          );
          streamifier.createReadStream(req.file.buffer).pipe(stream);
        });

      const result = await cloudUpload();
      const imageUrl = result.secure_url;
      const uploadedAt = dayjs().toISOString();

      db.run(
        `INSERT INTO scans (patient_name, patient_id, scan_type, region, image_url, uploaded_by, uploaded_at)
         VALUES (?,?,?,?,?,?,?)`,
        [patientName, patientId, scanType, region, imageUrl, req.user.id, uploadedAt],
        function (err) {
          if (err) {
            return res.status(500).render('upload', { user: req.user, error: 'DB error saving scan', success: null });
          }
          return res.render('upload', {
            user: req.user,
            error: null,
            success: `Scan uploaded (ID: ${this.lastID}).`
          });
        }
      );
    } catch (e) {
      console.error(e);
      res.status(500).render('upload', { user: req.user, error: 'Upload failed', success: null });
    }
  }
);

// Dentist scans viewer
app.get('/scans', requireAuth, requireRole('DENTIST'), (req, res) => {
  db.all(
    `SELECT s.*, u.email AS tech_email
     FROM scans s
     JOIN users u ON u.id = s.uploaded_by
     ORDER BY datetime(uploaded_at) DESC`,
    [],
    (err, rows) => {
      if (err) return res.status(500).send('DB Error');
      res.render('scans', { user: req.user, scans: rows });
    }
  );
});

// Full image just opens Cloudinary link (we render a link in UI)

// Generate PDF per scan
app.get('/scans/:id/pdf', requireAuth, requireRole('DENTIST'), async (req, res) => {
  const id = req.params.id;
  db.get(`SELECT * FROM scans WHERE id = ?`, [id], async (err, scan) => {
    if (err) return res.status(500).send('DB Error');
    if (!scan) return res.status(404).send('Scan not found');

    try {
      // Fetch image as buffer
      const imgResp = await axios.get(scan.image_url, { responseType: 'arraybuffer' });
      const imgBuffer = Buffer.from(imgResp.data);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename=scan-${id}.pdf`);

      const doc = new PDFDocument({ autoFirstPage: false });
      doc.pipe(res);

      // First page with info
      doc.addPage({ margin: 50 });

      doc.fontSize(20).text('Patient Scan Report', { align: 'center' });
      doc.moveDown();

      doc.fontSize(12).text(`Patient Name: ${scan.patient_name}`);
      doc.text(`Patient ID: ${scan.patient_id}`);
      doc.text(`Scan Type: ${scan.scan_type}`);
      doc.text(`Region: ${scan.region}`);
      doc.text(`Upload Date: ${dayjs(scan.uploaded_at).format('YYYY-MM-DD HH:mm')}`);
      doc.moveDown();

      // Image (fit to page width keeping aspect ratio)
      const maxWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right; // usable width
      doc.image(imgBuffer, { fit: [maxWidth, 500], align: 'center' });

      doc.end();
    } catch (e) {
      console.error(e);
      res.status(500).send('Failed to build PDF');
    }
  });
});

// Start server (and seed)
seedUsers().then(() => {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
});
