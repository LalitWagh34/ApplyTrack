/**
 * Applications Service
 * Business logic for job applications lifecycle, Kanban transitions, and activity timelines
 */
import { prisma, Prisma, ApplicationStatus, PriorityLevel } from '@applytrack/database';
import { cryptoService } from '../../services/crypto.service.js';
import { nextFollowUpDate } from '../../services/followup-cadence.js';
import { createHash } from 'node:crypto';
import { ApplicationConflictError, ApplicationActionError } from './application-conflict.js';
import { parseApplicationDate, parseAppliedDate } from './application-dates.js';
import { isClosedApplicationStatus } from '../../services/followup-policy.js';
import {
  CreateApplicationDTO,
  UpdateApplicationDTO,
  ApplicationFilterQuery,
  InterviewProgress
} from './applications.types.js';

interface ManualTimelineEntry { eventType: string; description: string; metadata: Prisma.InputJsonObject }

export class ApplicationsService {
  private async mutateApplication(
    userId: string,
    applicationId: string,
    expectedVersion: number | undefined,
    intent: Record<string, unknown>,
    build: (application: Prisma.ApplicationGetPayload<{ include: { timeline: true } }>) => {
      data: Prisma.ApplicationUpdateInput;
      event?: ManualTimelineEntry;
      additionalEvents?: ManualTimelineEntry[];
    } | null
  ) {
    const canonical = Object.fromEntries(Object.entries(intent).sort(([left], [right]) => left.localeCompare(right)));
    const digest = createHash('sha256').update(JSON.stringify(['manual-application', userId, applicationId, expectedVersion, canonical])).digest('hex');
    const eventId = digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-5' + digest.slice(13, 16) + '-a' + digest.slice(17, 20) + '-' + digest.slice(20, 32);
    return prisma.$transaction(async transaction => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Application"
        WHERE "id" = ${applicationId} AND "userId" = ${userId} AND "isArchived" = false
        FOR UPDATE`;
      if (!locked.length) return null;
      const include = { timeline: { take: 5, orderBy: { createdAt: 'desc' as const } }, emailThreads: { select: { threadId: true as const, createdAt: true as const }, orderBy: { createdAt: 'asc' as const } } };
      const current = await transaction.application.findFirst({ where: { id: applicationId, userId, isArchived: false }, include });
      if (!current) return null;
      const previous = await transaction.timelineEvent.findUnique({ where: { id: eventId }, select: { applicationId: true } });
      if (previous?.applicationId === applicationId) return this.decryptApplication(current);
      if (expectedVersion === undefined || current.version !== expectedVersion) throw new ApplicationConflictError();
      const change = build(current);
      if (!change) return this.decryptApplication(current);
      const primaryEvent = { id: eventId, ...(change.event || { eventType: 'APPLICATION_UPDATED', description: 'Application details updated', metadata: { source: 'manual' } }) };
      const extraEvents = (change.additionalEvents || []).map((event, index) => {
        const extra = createHash('sha256').update(eventId + ':extra:' + index).digest('hex');
        return { ...event, id: extra.slice(0, 8) + '-' + extra.slice(8, 12) + '-5' + extra.slice(13, 16) + '-a' + extra.slice(17, 20) + '-' + extra.slice(20, 32) };
      });
      const updated = await transaction.application.update({
        where: { id: applicationId, userId, isArchived: false },
        data: {
          ...change.data,
          version: { increment: 1 },
          timeline: { create: extraEvents.length ? [primaryEvent, ...extraEvents] : primaryEvent }
        },
        include
      });
      return this.decryptApplication(updated);
    });
  }
  /**
   * Helper to decrypt sensitive fields from an application record
   */
  private decryptApplication<T extends Record<string, any>>(app: T): T {
    if (!app) return app;
    return {
      ...app,
      companyName: cryptoService.safeDecrypt(app.companyName) || app.companyName,
      roleTitle: cryptoService.safeDecrypt(app.roleTitle) || app.roleTitle,
      notes: cryptoService.safeDecrypt(app.notes) ?? app.notes,
      salaryRange: cryptoService.safeDecrypt(app.salaryRange) ?? app.salaryRange,
      jobUrl: cryptoService.safeDecrypt(app.jobUrl) ?? app.jobUrl,
      location: cryptoService.safeDecrypt(app.location) ?? app.location,
      ...(Array.isArray(app.timeline) ? { timeline: app.timeline.map((event: { description: string }) => ({ ...event, description: cryptoService.safeDecrypt(event.description) ?? event.description })) } : {})
    };
  }

  /**
   * Lists active applications directly from PostgreSQL; the browser caches its own snapshot.
   */
  public async listApplications(userId: string, filters: ApplicationFilterQuery) {
    const whereClause: {
      userId: string;
      isArchived: boolean;
      status?: ApplicationStatus;
    } = {
      userId,
      isArchived: false
    };

    if (filters.status) {
      whereClause.status = filters.status as ApplicationStatus;
    }

    const [rawApplications, totalCount] = await Promise.all([
      prisma.application.findMany({
        where: whereClause,
        orderBy: [{ appliedDate: 'desc' }, { updatedAt: 'desc' }],
        include: {
          emailThreads: { select: { threadId: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
          timeline: {
            take: 3,
            orderBy: { createdAt: 'desc' }
          }
        }
      }),
      prisma.application.count({ where: whereClause })
    ]);

    // Decrypt all application fields in memory
    let applications = rawApplications.map((app) => this.decryptApplication(app));

    // Handle search filter in memory over decrypted companyName and roleTitle
    if (filters.search) {
      const q = filters.search.toLowerCase();
      applications = applications.filter(
        (app) =>
          (app.companyName && app.companyName.toLowerCase().includes(q)) ||
          (app.roleTitle && app.roleTitle.toLowerCase().includes(q)) ||
          (app.notes && app.notes.toLowerCase().includes(q))
      );
    }

    const result = {
      applications,
      totalCount: filters.search ? applications.length : totalCount
    };

    return result;
  }

  /**
   * Retrieves single application with full timeline history and follow-up logs
   */
  public async getApplicationById(userId: string, applicationId: string) {
    const application = await prisma.application.findFirst({
      where: {
        id: applicationId,
        userId,
        isArchived: false
      },
      include: {
        emailThreads: { select: { threadId: true, createdAt: true }, orderBy: { createdAt: 'asc' } },
        timeline: {
          orderBy: { createdAt: 'desc' }
        },
        followUps: {
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    return application ? this.decryptApplication(application) : null;
  }

  /**
   * Creates a new application card and schedules the initial 7-day follow-up
   */
  public async createApplication(userId: string, data: CreateApplicationDTO) {
    const stageDueDate = parseApplicationDate(data.stageDueDate);
    const appliedDate = parseAppliedDate(data.appliedDate) ?? new Date();
    // Historical entries keep their age and initial follow-up schedule.
    const owner = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
    const initialFollowUp = nextFollowUpDate(appliedDate, owner?.preferences);

    const notesValue = data.notes || (data.source ? `Source: ${data.source}` : null);

    const createData: Prisma.ApplicationUncheckedCreateInput = {
      userId,
      companyName: cryptoService.encrypt(data.companyName),
      companyDomain: data.companyDomain || null,
      roleTitle: cryptoService.encrypt(data.roleTitle),
      location: data.location ? cryptoService.encrypt(data.location) : null,
      salaryRange: data.salaryRange ? cryptoService.encrypt(data.salaryRange) : null,
      jobUrl: data.jobUrl ? cryptoService.encrypt(data.jobUrl) : null,
      notes: notesValue ? cryptoService.encrypt(notesValue) : null,
      priority: (data.priority as PriorityLevel) || PriorityLevel.MEDIUM,
      status: (data.status as ApplicationStatus) || ApplicationStatus.APPLIED,
      appliedDate,
      nextFollowUpDate: isClosedApplicationStatus(data.status || 'APPLIED') ? null : initialFollowUp,
      timeline: {
        create: {
          eventType: 'STATUS_CHANGED',
          description: `Applied to ${data.companyName} for ${data.roleTitle}`,
          metadata: { stage: data.status || ApplicationStatus.APPLIED, appliedDate: appliedDate.toISOString() }
        }
      }
    };

    if (stageDueDate && !isClosedApplicationStatus(data.status || 'APPLIED')) {
      createData.stageDueDate = stageDueDate;
    }

    const application = await prisma.application.create({
      data: createData,
      include: {
        timeline: true,
        emailThreads: { select: { threadId: true, createdAt: true }, orderBy: { createdAt: 'asc' } }
      }
    });

    return this.decryptApplication(application);
  }

  /**
   * Updates stage status (Kanban column drag-and-drop)
   */
  public async updateStatus(userId: string, applicationId: string, newStatus: string, expectedVersion?: number) {
    return this.updateApplication(userId, applicationId, { status: newStatus as ApplicationStatus, expectedVersion });
  }

  public async updateApplication(userId: string, applicationId: string, data: UpdateApplicationDTO) {
    const appliedDate = parseAppliedDate(data.appliedDate);
    const owner = appliedDate ? await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } }) : null;
    const stageDueDate = parseApplicationDate(data.stageDueDate);
    const requestedFollowUp = parseApplicationDate(data.nextFollowUpDate, 'follow-up');
    const { expectedVersion, ...intent } = data;
    return this.mutateApplication(userId, applicationId, expectedVersion, intent, existing => {
      const update: Prisma.ApplicationUpdateInput = {};
      if (data.companyName) update.companyName = cryptoService.encrypt(data.companyName);
      if (data.roleTitle) update.roleTitle = cryptoService.encrypt(data.roleTitle);
      for (const field of ['location', 'salaryRange', 'jobUrl', 'notes'] as const) {
        if (data[field] !== undefined) update[field] = data[field] ? cryptoService.encrypt(data[field]) : null;
      }
      if (data.companyDomain !== undefined) update.companyDomain = data.companyDomain;
      if (data.priority) update.priority = data.priority as PriorityLevel;
      const changedStage = data.status && data.status !== existing.status;
      const appliedDateChanged = Boolean(appliedDate && appliedDate.getTime() !== existing.appliedDate.getTime());
      let appliedDateEvent: ManualTimelineEntry | undefined;
      if (appliedDateChanged && appliedDate) {
        const recordedMail = [existing.lastInboundDate, existing.lastOutboundDate].filter((date): date is Date => Boolean(date));
        if (recordedMail.some(date => appliedDate > date)) throw new ApplicationActionError('Applied on must be on or before recorded application emails.', 400);
        update.appliedDate = appliedDate;
        const originalReminder = nextFollowUpDate(existing.appliedDate, owner?.preferences);
        if (!isClosedApplicationStatus(existing.status) && !isClosedApplicationStatus(data.status || existing.status) && !existing.hasReply && !existing.lastOutboundDate
          && !existing.assessmentSubmittedAt && !existing.interviewCompletedAt && existing.followUpCount === 0
          && existing.nextFollowUpDate?.getTime() === originalReminder.getTime()) {
          update.nextFollowUpDate = nextFollowUpDate(appliedDate, owner?.preferences);
        }
        appliedDateEvent = { eventType: 'APPLIED_DATE_CHANGED', description: 'Corrected the original applied date', metadata: {
          source: 'manual', previousAppliedDate: existing.appliedDate.toISOString(), newAppliedDate: appliedDate.toISOString()
        } };
      }
      const reopening = changedStage && isClosedApplicationStatus(existing.status) && !isClosedApplicationStatus(data.status!);
      if (requestedFollowUp !== undefined && !reopening) throw new ApplicationActionError('Choose a follow-up date when reopening a closed application.', 400);
      if (requestedFollowUp && requestedFollowUp.getTime() <= Date.now()) throw new ApplicationActionError('Choose a future follow-up date.', 400);
      if (requestedFollowUp && existing.hasReply && !existing.lastInboundDate) throw new ApplicationActionError('The previous reply date is unavailable. Reopen without a recruiter reminder, or schedule an interview check-in after completion.', 400);
      if (requestedFollowUp && existing.lastInboundDate && requestedFollowUp <= existing.lastInboundDate) throw new ApplicationActionError('Choose a follow-up date after the latest recruiter reply.', 400);
      if (changedStage) {
        update.status = data.status as ApplicationStatus;
        update.assessmentSubmittedAt = null;
        update.interviewCompletedAt = null;
        update.interviewFollowUpAt = null;
        update.stageDueDate = null;
        if (isClosedApplicationStatus(data.status!) || reopening) update.nextFollowUpDate = null;
        if (reopening) update.nextFollowUpDate = requestedFollowUp ?? null;
      }
      if (data.stageDueDate !== undefined && !isClosedApplicationStatus(data.status || existing.status) && (!(existing.assessmentSubmittedAt || existing.interviewCompletedAt) || changedStage)) {
        update.stageDueDate = stageDueDate;
      }
      if (!Object.keys(update).length) return null;
      return {
        data: update,
        ...(changedStage && { event: {
          eventType: 'STATUS_CHANGED',
          description: 'Moved stage from ' + existing.status + ' to ' + data.status,
          metadata: { previousStatus: existing.status, newStatus: data.status!, source: 'manual' }
        } }),
        ...(appliedDateEvent && (changedStage ? { additionalEvents: [appliedDateEvent] } : { event: appliedDateEvent }))
      };
    });
  }

  public async updateAssessmentSubmission(userId: string, applicationId: string, action: 'submit' | 'undo', expectedVersion?: number) {
    return this.updateMilestone(userId, applicationId, { kind: 'assessment', action }, expectedVersion);
  }

  public async updateInterviewProgress(userId: string, applicationId: string, progress: InterviewProgress, expectedVersion?: number) {
    return this.updateMilestone(userId, applicationId, { kind: 'interview', ...progress }, expectedVersion);
  }

  private async updateMilestone(userId: string, applicationId: string,
    change: { kind: 'assessment'; action: 'submit' | 'undo' } | { kind: 'interview' } & InterviewProgress,
    expectedVersion?: number
  ) {
    const application = await this.mutateApplication(userId, applicationId, expectedVersion, change, current => {
      const assessment = change.kind === 'assessment';
      if (current.status !== (assessment ? ApplicationStatus.OA_TEST : ApplicationStatus.INTERVIEW)) {
        throw new ApplicationActionError('The application stage changed. Refresh to see its current stage.');
      }
      const completedAt = assessment ? current.assessmentSubmittedAt : current.interviewCompletedAt;
      const data: Prisma.ApplicationUpdateInput = {};
      let eventType: string;
      let description: string;
      if (change.kind === 'assessment') {
        const submitting = change.action === 'submit';
        if (submitting === Boolean(completedAt)) return null;
        data.assessmentSubmittedAt = submitting ? new Date() : null;
        data.nextFollowUpDate = null;
        eventType = submitting ? 'ASSESSMENT_SUBMITTED' : 'ASSESSMENT_REOPENED';
        description = submitting ? 'Assessment marked as submitted' : 'Assessment submission undone';
      } else {
        const followUpAt = parseApplicationDate(change.followUpAt, 'follow-up') ?? null;
        if (change.action === 'follow-up' && !completedAt) throw new ApplicationActionError('Mark the interview completed before scheduling a check-in.');
        if (change.action === 'complete' && completedAt || change.action === 'undo' && !completedAt) return null;
        if (change.action === 'follow-up' && (current.interviewFollowUpAt?.getTime() ?? null) === (followUpAt?.getTime() ?? null)) return null;
        if (change.action === 'complete') data.interviewCompletedAt = new Date();
        data.nextFollowUpDate = null;
        if (change.action === 'undo') data.interviewCompletedAt = null;
        data.interviewFollowUpAt = change.action === 'undo' ? null : followUpAt;
        eventType = change.action === 'complete' ? 'INTERVIEW_COMPLETED' : change.action === 'undo' ? 'INTERVIEW_REOPENED' : 'INTERVIEW_FOLLOW_UP_UPDATED';
        description = change.action === 'complete' ? 'Interview marked as completed' : change.action === 'undo' ? 'Interview completion undone'
          : followUpAt ? 'Interview follow-up scheduled' : 'Interview follow-up cleared';
      }
      return { data, event: {
        eventType, description,
        metadata: {
          source: 'manual', originalDeadline: current.stageDueDate?.toISOString() ?? null,
          ...(change.kind === 'interview' && { followUpAt: data.interviewFollowUpAt instanceof Date ? data.interviewFollowUpAt.toISOString() : null })
        }
      } };
    });
    return application ? { kind: 'updated' as const, application } : { kind: 'missing' as const };
  }

  /**
   * Soft-deletes application (isArchived = true) - Complying with Guardrail 6
   */
  public async archiveApplication(userId: string, applicationId: string) {
    const existing = await prisma.application.findFirst({
      where: { id: applicationId, userId, isArchived: false }
    });

    if (!existing) {
      return null;
    }

    await prisma.application.update({
      where: { id: applicationId },
      data: {
        isArchived: true,
        version: { increment: 1 },
        timeline: {
          create: {
            eventType: 'ARCHIVED',
            description: 'Application was archived'
          }
        }
      }
    });

    return { archived: true, id: applicationId };
  }

  /**
   * Batch soft-deletes applications (isArchived = true) - Complying with Guardrail 6
   */
  public async batchArchiveApplications(userId: string, applicationIds: string[]) {
    if (!applicationIds || applicationIds.length === 0) {
      return { count: 0 };
    }

    const result = await prisma.application.updateMany({
      where: {
        userId,
        id: { in: applicationIds },
        isArchived: false
      },
      data: {
        isArchived: true,
        version: { increment: 1 }
      }
    });

    return { count: result.count };
  }

  /**
   * Aggregates Kanban column counts
   */
  public async getKanbanMetrics(userId: string) {
    const counts = await prisma.application.groupBy({
      by: ['status'],
      where: { userId, isArchived: false },
      _count: { _all: true }
    });

    const metricMap: Record<string, number> = {
      APPLIED: 0,
      OA_TEST: 0,
      INTERVIEW: 0,
      OFFER: 0,
      REJECTED: 0,
      GHOSTED: 0
    };

    for (const item of counts) {
      metricMap[item.status] = item._count._all;
    }

    return metricMap;
  }
}

export const applicationsService = new ApplicationsService();
export default applicationsService;
