import "server-only";
import type { Application } from "../../../company-brain/src/application";

export function application() {
  return (globalThis as typeof globalThis & { dirayaApplication?: Application }).dirayaApplication;
}
