// Reading another person's calendar: the one place that decides what of it the member may see (Google's answer only;
// a title only where Google shows details). `VisibleCalendarEvent` is made only there, so no other file can hand on
// an event it built from Google's raw answer.
export default { file: 'server/src/services/google-calendar-others.ts', types: ['VisibleCalendarEvent'] }
