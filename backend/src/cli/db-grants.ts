import { applyGrants } from '../common/database/grants';

const owner = process.env.MIGRATION_DATABASE_URL;
const app = process.env.DATABASE_URL;
if (!owner || !app) throw new Error('MIGRATION_DATABASE_URL and DATABASE_URL are required');
void applyGrants(owner, app).then(() => console.log('Application role ready.'));
