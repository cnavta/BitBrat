/**
 * The admin module system (Sprint 75, technical-architecture.md 6.3).
 *
 * A later admin screen is a new directory under `modules/`, a new entry in the Bit's module array and a new
 * route tree in the web application. Nothing else in the Bit changes.
 */
import type { Router } from 'express';
import type { Logger } from '../../../common/logging';
import type { AdminUiSettings } from '../config';

export interface AdminModuleDeps {
  settings: AdminUiSettings;
  logger: Logger;
}

export interface AdminModule {
  /** 'tools'. Also the API segment: routes are mounted at `/api/v1/<id>`. */
  id: string;
  /** 'Tool workbench'. */
  title: string;
  /** Path of the module in the web application, e.g. '/tools'. */
  basePath: string;
  /** Permission needed to see and use the module. */
  permission: string;
  registerRoutes(router: Router, deps: AdminModuleDeps): void;
}
