/**
 * How much room the disk holding the companies' repositories has left (push-check.md "Limits on receiving").
 * Behind a port so a test can say "the disk is nearly full" without filling one (`adapters/disk-space.ts` reads it).
 */
export interface DiskSpace {
  /** Bytes an unprivileged process may still write on the file system holding the repositories. Rejects when unreadable. */
  freeBytes(): Promise<number>
}
