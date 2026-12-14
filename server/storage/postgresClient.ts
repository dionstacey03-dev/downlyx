import postgres from 'postgres';

type SqlClient = ReturnType<typeof postgres>;

let client: SqlClient | undefined;

function getPoolMax(): number {
  const configured = Number(process.env.DATABASE_POOL_MAX);
  if (!Number.isInteger(configured) || configured < 1) return 5;
  return Math.min(configured, 20);
}

function resolveSslMode(connectionString: string): boolean | 'require' {
  try {
    const parsed = new URL(connectionString);
    return parsed.searchParams.get('sslmode') === 'disable' ? false : 'require';
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
}

export function getPostgres(): SqlClient {
  if (client) return client;

  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new Error('DATABASE_URL is required when PostgreSQL storage is enabled.');
  }

  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (
    (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') ||
    !parsed.hostname ||
    !parsed.pathname ||
    parsed.pathname === '/'
  ) {
    throw new Error('DATABASE_URL must identify a PostgreSQL database.');
  }

  client = postgres(connectionString, {
    max: getPoolMax(),
    idle_timeout: 20,
    connect_timeout: 10,
    max_lifetime: 30 * 60,
    prepare: false,
    ssl: resolveSslMode(connectionString),
    connection: {
      application_name: 'downlyx-api',
    },
  });

  return client;
}

export async function checkPostgresConnection(): Promise<void> {
  await getPostgres()`SELECT 1`;
}

export async function closePostgres(): Promise<void> {
  if (!client) return;
  const current = client;
  client = undefined;
  await current.end({ timeout: 5 });
}
