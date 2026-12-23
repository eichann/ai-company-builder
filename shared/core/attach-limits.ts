/**
 * A file the person sends with a browser write (design 「ブラウザの添付」 12-23): one rule for every place a file may come
 * from — the company folder (read by the app) or a file the person picked in a connected service (read by the server with
 * the person's own permission) — so the server and the app refuse the same sizes.
 *
 * - `fileBytes`: one file as read (a service's document exported as a PDF counts as the export's size);
 * - `perRun`: files put into the page in one run, whatever they came from;
 * - `bodyBytes`: a write that carries files, as the app builds it.
 */
export const ATTACH_LIMITS = Object.freeze({
  fileBytes: 10 * 1024 * 1024,
  perRun: 8,
  bodyBytes: 25 * 1024 * 1024,
})
