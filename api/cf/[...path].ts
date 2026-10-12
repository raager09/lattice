import { createCfHandler } from '../_lib/cf-proxy';

export const config = { runtime: 'edge' };

export default createCfHandler({
  apiKey: process.env.CF_API_KEY,
  fetch,
  vercelEnv: process.env.VERCEL_ENV,
  log: (e) => console.log(JSON.stringify(e)),
});
