// Only these two operations cross from the Node startup module into Next.js.
export interface Application {
  ready(): Promise<boolean>;
  personal(request: Request): Promise<200 | 202 | 401 | 403 | 412 | 503>;
}
