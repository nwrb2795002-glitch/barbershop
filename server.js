const config = require('./src/config');
const { createApp } = require('./src/app');

const app = createApp({ enableAutoBackup: !config.DATABASE_URL });

app.server.listen(config.PORT, config.HOST, () => {
  console.log(`Salon Al-Moallem running on http://${config.HOST}:${config.PORT}`);
  if (config.DATABASE_URL) return;
  app.runDailyBackupIfNeeded().catch((err) => {
    console.error('Initial daily backup check failed:', err?.message || err);
  });
});

function shutdown() {
  app.close().then(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
