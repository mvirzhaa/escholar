require('dotenv').config();
const path = require('path');

const env = process.env;
const baseUrl = (env.BASE_URL || '').replace(/\/+$/, '');
let basePath = '';
try { basePath = baseUrl ? new URL(baseUrl).pathname.replace(/\/+$/, '') : ''; } catch {}
if (env.BASE_PATH !== undefined) basePath = String(env.BASE_PATH).replace(/\/+$/, '');

module.exports = {
  port: parseInt(env.PORT || '3000', 10),
  isProd: env.NODE_ENV === 'production',
  appName: env.APP_NAME || 'eScholar',
  institusi: env.INSTITUSI || 'Universitas',
  baseUrl,
  basePath,
  sessionSecret: env.SESSION_SECRET || 'dev-secret-ganti-saya',
  databaseUrl: env.DATABASE_URL || 'postgres://escholar:escholar@localhost:5432/escholar',
  uploadDir: path.resolve(env.UPLOAD_DIR || './uploads'),
  maxUploadMb: parseInt(env.MAX_UPLOAD_MB || '5', 10),
  mahasiswa: {
    // email login mahasiswa dibuat otomatis: <NPM>@<domain> bila data email belum ada
    emailDomain: (env.STUDENT_EMAIL_DOMAIN || 'student.uika-bogor.ac.id').replace(/^@/, ''),
    passwordAwal: env.DEFAULT_STUDENT_PASSWORD || 'password123',
    wajibGantiPassword: (env.WAJIB_GANTI_PASSWORD_AWAL || 'true') === 'true',
  },
  presensiTokenMenit: parseInt(env.PRESENSI_TOKEN_MENIT || '30', 10),
  desil: {
    provider: env.DESIL_PROVIDER || 'manual',
    apiUrl: env.DTSEN_API_URL || '',
    apiKey: env.DTSEN_API_KEY || '',
    timeoutMs: parseInt(env.DTSEN_API_TIMEOUT_MS || '8000', 10),
  },
};
