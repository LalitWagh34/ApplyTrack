import type { Application, ApplicationStatus, PriorityLevel } from '../types/application.types.js';
import { localDateFields } from '../utils/applicationDates.js';

export interface ApplicationDraft {
  appliedOn: string;
  notes: string;
  status: ApplicationStatus;
  priority: PriorityLevel;
  stageDueDate: string;
  stageTime: string;
  stageInstant: string;
  deadlineEdited: boolean;
}

export function draftFromApplication(application: Application): ApplicationDraft {
  const fields = localDateFields(application.stageDueDate);
  return {
    appliedOn: localDateFields(application.appliedDate).date,
    notes: application.notes || '', status: application.status, priority: application.priority,
    stageDueDate: fields.date, stageTime: fields.time, stageInstant: application.stageDueDate || '', deadlineEdited: false
  };
}

export function reviewApplicationDraft(baseline: Application, latest: Application, draft: ApplicationDraft): ApplicationDraft {
  const original = draftFromApplication(baseline);
  const fresh = draftFromApplication(latest);
  return {
    ...fresh,
    appliedOn: draft.appliedOn !== original.appliedOn ? draft.appliedOn : fresh.appliedOn,
    notes: draft.notes !== original.notes ? draft.notes : fresh.notes,
    priority: draft.priority !== original.priority ? draft.priority : fresh.priority,
    // An edited deadline belongs to the stage the user was editing. Keep that
    // stage visible for review rather than attaching its deadline to a new one.
    status: draft.status !== original.status || draft.deadlineEdited ? draft.status : fresh.status,
    ...(draft.deadlineEdited && { stageDueDate: draft.stageDueDate, stageTime: draft.stageTime, stageInstant: draft.stageInstant, deadlineEdited: true })
  };
}
