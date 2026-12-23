import { createApp } from './app';
import { loadConfig } from './common/config';

async function bootstrap(): Promise<void> {
  const config = loadConfig();
  const app = await createApp(config);
  await app.listen(config.port);
}
void bootstrap();
