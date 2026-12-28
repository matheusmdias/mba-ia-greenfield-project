import type { ConfigType } from '@nestjs/config';
import type { TypeOrmModuleOptions } from '@nestjs/typeorm';
import databaseConfig from '../config/database.config';

/**
 * TypeORM root options shared by the API (`AppModule`) and the worker
 * (`WorkerModule`); connection parameters come only from `databaseConfig`.
 * The schema is owned by migrations, never synchronized.
 */
export function typeOrmOptionsFactory(
  config: ConfigType<typeof databaseConfig>,
): TypeOrmModuleOptions {
  return {
    type: 'postgres',
    host: config.host,
    port: config.port,
    username: config.username,
    password: config.password,
    database: config.name,
    autoLoadEntities: true,
    synchronize: false,
  };
}
