const express = require('express');
const config = require('./config');
const app = require('./app');

const serverApp = config.basePath
  ? express().set('trust proxy', config.isProd ? 1 : 0).use(config.basePath, app)
  : app;

serverApp.listen(config.port, () => {
  console.log(`${config.appName} berjalan di http://localhost:${config.port}${config.basePath}`);
});
