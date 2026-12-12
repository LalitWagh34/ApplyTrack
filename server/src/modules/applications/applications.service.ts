/**
 * Applications Service
 * Business logic for job applications lifecycle, Kanban transitions, and activity timelines
 */
import { prisma, Prisma, ApplicationStatus, PriorityLevel } from '@applytrack/database';
import { cryptoService } from '../../services/crypto.service.js';
import { nextFollowUpDate } from '../../services/followup-cadence.js';
import {
  CreateApplicationDTO,
  UpdateApplicationDTO,
  ApplicationFilterQuery,
  InterviewProgress
} from './applications.types.js';

export class ApplicationsService {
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
    // Initial follow-up set for 7 days from now
    const owner = await prisma.user.findUnique({ where: { id: userId }, select: { preferences: true } });
    const initialFollowUp = nextFollowUpDate(new Date(), owner?.preferences);

    const notesValue = data.notes || (data.source ? `Source: ${data.source}` : null);

    const createData: any = {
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
      appliedDate: new Date(),
      nextFollowUpDate: initialFollowUp,
      timeline: {
        create: {
          eventType: 'STATUS_CHANGED',
          description: `Applied to ${data.companyName} for ${data.roleTitle}`,
          metadata: { stage: data.status || ApplicationStatus.APPLIED }
        }
      }
    };

    if (data.stageDueDate) {
      createData.stageDueDate = new Date(data.stageDueDate);
    }

    const application = await prisma.application.create({
      data: createData,
      include: {
        timeline: true
      }
    });

    return this.decryptApplication(application);
  }

  /**
   * Updates stage status (Kanban column drag-and-drop)
   */
  public async updateStatus(userId: string, applicationId: string, newStatus: string) {
    const existing = await prisma.application.findFirst({
      where: { id: applicationId, userId, isArchived: false }
    });

    if (!existing) {
      return null;
    }

    const targetStatus = newStatus as ApplicationStatus;

    // If moved to OFFER or REJECTED, cancel pending follow-up countdown
    const isTerminalStage = targetStatus === ApplicationStatus.OFFER || targetStatus === ApplicationStatus.REJECTED;
    const nextFollowUpDate = isTerminalStage ? null : existing.nextFollowUpDate;

    const updated = await prisma.application.update({
      where: { id: applicationId },
      data: {
        status: targetStatus,
        nextFollowUpDate,
        ...(targetStatus !== existing.status && { stageDueDate: null, assessmentSubmittedAt: null, interviewCompletedAt: null, interviewFollowUpAt: null }),
        timeline: {
          create: {
            eventType: 'STATUS_CHANGED',
            description: `Moved stage from ${existing.status} to ${targetStatus}`,
            metadata: {
              previousStatus: existing.status,
              newStatus: targetStatus
            }
          }
        }
      },
      include: {
        timeline: {
          take: 5,
          orderBy: { createdAt: 'desc' }
        }
      }
    });

    return this.decryptApplication(updated);
  }

  /**
   * Updates application metadata (notes, salary, role, priority, stageDueDate)
   */
  public async updateApplication(userId: string, applicationId: string, data: UpdateApplicationDTO) {
    const existing = await prisma.application.findFirst({
      where: { id: applicationId, userId, isArchived: false }
    });

    if (!existing) {
      return null;
    }

    const updateData: Prisma.ApplicationUpdateInput = {};

    if (data.companyName) updateData.companyName = cryptoService.encrypt(data.companyName);
    if (data.companyDomain !== undefined) updateData.companyDomain = data.companyDomain;
    if (data.roleTitle) updateData.roleTitle = cryptoService.encrypt(data.roleTitle);
    if (data.location !== undefined) updateData.location = data.location ? cryptoService.encrypt(data.location) : null;
    if (data.salaryRange !== undefined) updateData.salaryRange = data.salaryRange ? cryptoService.encrypt(data.salaryRange) : null;
    if (data.jobUrl !== undefined) updateData.jobUrl = data.jobUrl ? cryptoService.encrypt(data.jobUrl) : null;
    if (data.status) updateData.status = data.status as ApplicationStatus;
    if (data.status && data.status !== existing.status) {
      updateData.assessmentSubmittedAt = null;
      updateData.interviewCompletedAt = null;
      updateData.interviewFollowUpAt = null;
      updateData.stageDueDate = null;
      updateData.timeline = { create: { eventType: 'STATUS_CHANGED', description: `Moved stage from ${existing.status} to ${data.status}`, metadata: { previousStatus: existing.status, newStatus: data.status, source: 'manual' } } };
      if (data.status === 'OFFER' || data.status === 'REJECTED') updateData.nextFollowUpDate = null;
    }
    if (data.priority) updateData.priority = data.priority as PriorityLevel;
    if (data.stageDueDate !== undefined && (!(existing.assessmentSubmittedAt || existing.interviewCompletedAt) || data.status && data.status !== existing.status)) {
      updateData.stageDueDate = data.stageDueDate ? new Date(data.stageDueDate) : null;
    }
    if (data.notes !== undefined) updateData.notes = data.notes ? cryptoService.encrypt(data.notes) : null;

    const updated = await prisma.application.update({
      where: { id: applicationId },
      data: updateData
    });

    return this.decryptApplication(updated);
  }

  public async updateAssessmentSubmission(userId: string, applicationId: string, action: 'submit' | 'undo') {
    return this.updateMilestone(userId, applicationId, { kind: 'assessment', action });
  }

  public async updateInterviewProgress(userId: string, applicationId: string, progress: InterviewProgress) {
    return this.updateMilestone(userId, applicationId, { kind: 'interview', ...progress });
  }

  private async updateMilestone(userId: string, applicationId: string, change: { kind: 'assessment'; action: 'submit' | 'undo' } | { kind: 'interview' } & InterviewProgress) {
    return prisma.$transaction(async transaction => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Application"
        WHERE "id" = ${applicationId} AND "userId" = ${userId} AND "isArchived" = false
        FOR UPDATE`;
      if (!locked.length) return { kind: 'missing' as const };

      const include = { timeline: { take: 5, orderBy: { createdAt: 'desc' as const } } };
      const application = await transaction.application.findUnique({ where: { id: applicationId }, include });
      if (!application) return { kind: 'missing' as const };
      const assessment = change.kind === 'assessment';
      if (application.status !== (assessment ? ApplicationStatus.OA_TEST : ApplicationStatus.INTERVIEW)) return { kind: 'wrong-stage' as const };
      const completedAt = assessment ? application.assessmentSubmittedAt : application.interviewCompletedAt;
      const unchanged = () => ({ kind: 'updated' as const, application: this.decryptApplication(application) });
      const data: Prisma.ApplicationUpdateInput = {};
      let eventType: string;
      let description: string;
      if (change.kind === 'assessment') {
        const submitting = change.action === 'submit';
        if (submitting === Boolean(completedAt)) return unchanged();
        data.assessmentSubmittedAt = submitting ? new Date() : null;
        eventType = submitting ? 'ASSESSMENT_SUBMITTED' : 'ASSESSMENT_REOPENED';
        description = submitting ? 'Assessment marked as submitted' : 'Assessment submission undone';
      } else {
        const followUpAt = change.followUpAt ? new Date(change.followUpAt) : null;
        if (followUpAt && !Number.isFinite(followUpAt.getTime())) return { kind: 'invalid-date' as const };
        if (change.action === 'follow-up' && !completedAt) return { kind: 'not-completed' as const };
        if (change.action === 'complete' && completedAt || change.action === 'undo' && !completedAt) return unchanged();
        if (change.action === 'follow-up' && (application.interviewFollowUpAt?.getTime() ?? null) === (followUpAt?.getTime() ?? null)) return unchanged();
        if (change.action === 'complete') data.interviewCompletedAt = new Date();
        if (change.action === 'undo') data.interviewCompletedAt = null;
        data.interviewFollowUpAt = change.action === 'undo' ? null : followUpAt;
        eventType = change.action === 'complete' ? 'INTERVIEW_COMPLETED' : change.action === 'undo' ? 'INTERVIEW_REOPENED' : 'INTERVIEW_FOLLOW_UP_UPDATED';
        description = change.action === 'complete' ? 'Interview marked as completed' : change.action === 'undo' ? 'Interview completion undone'
          : followUpAt ? 'Interview follow-up scheduled' : 'Interview follow-up cleared';
      }

      const updated = await transaction.application.update({
        where: { id: applicationId },
        data: {
          ...data,
          timeline: {
            create: {
              eventType,
              description,
              metadata: {
                source: 'manual',
                originalDeadline: application.stageDueDate?.toISOString() ?? null,
                ...(change.kind === 'interview' && { followUpAt: data.interviewFollowUpAt instanceof Date ? data.interviewFollowUpAt.toISOString() : null })
              }
            }
          }
        },
        include
      });
      return { kind: 'updated' as const, application: this.decryptApplication(updated) };
    });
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
        isArchived: true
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
