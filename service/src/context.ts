import type { Clock } from "./clock";
import type { ServiceConfig } from "./config";
import type { Db } from "./db/sqlite";
import type { Logger } from "./log";

export interface ServiceContext {
  config: ServiceConfig;
  db: Db;
  clock: Clock;
  log: Logger;
  hooks: { userDisabled: Array<(userId: number) => void> };
}
