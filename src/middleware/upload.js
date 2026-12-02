const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const config = require('../config');
const { verifyCsrf } = require('./core');

fs.mkdirSync(config.uploadDir, { recursive: true });

const ALLOWED = {
  dokumen: ['.pdf', '.jpg', '.jpeg', '.png'],
  csv: ['.csv', '.txt'],
};

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, config.uploadDir),
  // nama file: u<idUser>-<acak>.<ext>  (prefix dipakai untuk kontrol akses mahasiswa)
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `u${req.user ? req.user.id : 0}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
  },
});

function make(kind) {
  return multer({
    storage: kind === 'csv' ? multer.memoryStorage() : storage,
    limits: { fileSize: config.maxUploadMb * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase();
      if (!ALLOWED[kind].includes(ext)) {
        return cb(new Error(`Tipe file ${ext || '(tanpa ekstensi)'} tidak diizinkan. Gunakan: ${ALLOWED[kind].join(', ')}`));
      }
      cb(null, true);
    },
  });
}

/**
 * Middleware upload + validasi CSRF.
 *   uploadFields([{ name: 'file_khs' }])           -> dokumen (pdf/jpg/png)
 *   uploadFields([{ name: 'file' }], 'csv')        -> csv di memori
 */
function uploadFields(fields, kind = 'dokumen') {
  const mw = make(kind).fields(fields.map((f) => ({ name: f.name, maxCount: f.maxCount || 1 })));
  return (req, res, next) => {
    mw(req, res, (err) => {
      if (err) {
        req.flash('danger', err.code === 'LIMIT_FILE_SIZE' ? `Ukuran file maksimal ${config.maxUploadMb} MB` : err.message);
        return res.redirect(req.get('Referer') || '/');
      }
      verifyCsrf(req, res, next);
    });
  };
}

/** nama file tersimpan dari field upload, atau null */
function savedName(req, field) {
  const f = req.files && req.files[field] && req.files[field][0];
  return f ? f.filename : null;
}

module.exports = { uploadFields, savedName };
