/** Words for import and row statuses (shared by the pages and the report). */
export const STATUS_LABEL: Record<string, string> = {
  draft: 'Not started (draft)',
  discarded: 'Discarded',
  queued: 'Waiting to start',
  running: 'Importing…',
  committed: 'Finished',
  failed: 'Stopped',
  undoing: 'Undoing…',
  undone: 'Undone',
};

export const ROW_LABEL: Record<string, string> = {
  pending: 'Waiting',
  invalid: 'Not imported (problem in the file)',
  created: 'Added',
  updated: 'Updated',
  skipped: 'Skipped (no changes)',
  failed: 'Failed',
  undone: 'Undone',
  undo_skipped: 'Kept (could not undo safely)',
};
