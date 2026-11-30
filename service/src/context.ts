import type { Clock } from "./clock";
import type { ServiceConfig } from "./config";
import type { Db } from "./db/sqlite";
import type { Logger } from "./log";
import type { Settings } from "./settings";

export interface ServiceContext {
  config: ServiceConfig;
  db: Db;
  clock: Clock;
  log: Logger;
  settings: Settings;
  hooks: { userDisabled: Array<(userId: number) => void> };
}
