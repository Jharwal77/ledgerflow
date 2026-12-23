require('dotenv').config();
const app = require('./app');

const PORT = Number(process.env.PORT || 3000);

app.listen(PORT, () => {
  console.log(`[ledgerflow-api] listening on http://0.0.0.0:${PORT}`);
});
