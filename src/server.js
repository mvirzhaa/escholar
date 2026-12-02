const config = require('./config');
const app = require('./app');

app.listen(config.port, () => {
  console.log(`${config.appName} berjalan di http://localhost:${config.port}`);
});
