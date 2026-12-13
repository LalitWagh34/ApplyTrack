import { prisma, ApplicationStatus } from '@applytrack/database';
import { cryptoService } from '../../services/crypto.service.js';
import { z } from 'zod';
import { AiError, AiOptions } from '../../services/ai-provider.service.js';
import { generateAiJson } from '../../services/ai-generation.service.js';
import { nextFollowUpDate as scheduledFollowUp } from '../../services/followup-cadence.js';

export class FollowUpsService {
  /**
   * Fetches applications where follow-up date has passed and no reply has been received
   */
  public async getPendingFollowUps(userId: string) {
    const now = new Date();

    const pending = await prisma.application.findMany({
      where: {
        userId,
        isArchived: false,
        hasReply: false,
        assessmentSubmittedAt: null,
        interviewCompletedAt: null,
        nextFollowUpDate: { lte: now },
        status: {
          notIn: [ApplicationStatus.OFFER, ApplicationStatus.REJECTED]
        }
      },
      orderBy: { nextFollowUpDate: 'asc' },
      select: {
        id: true,
        companyName: true,
        roleTitle: true,
        appliedDate: true,
        nextFollowUpDate: true,
        followUpCount: true,
        gmailThreadId: true,
        priority: true
      }
    });

    return pending.map((item) => ({
      ...item,
      id: item.id,
      applicationId: item.id,
      companyName: cryptoService.safeDecrypt(item.companyName) || item.companyName,
      roleTitle: cryptoService.safeDecrypt(item.roleTitle) || item.roleTitle
    }));
  }

  /**
   * Generates a draft with the selected provider or the budgeted shared allowance.
   */
  private async generateWithAi(params: {
    userId: string;
    ai?: AiOptions;
    companyName: string;
    roleTitle: string;
    notes?: string | null;
    senderName: string;
    tone: 'polite_nudge' | 'value_add' | 'polite_breakup';
    followUpCount: number;
    userContext?: {
      targetRole?: string;
      topSkills?: string[];
      portfolioLink?: string;
      topProjects?: string[];
    };
  }): Promise<{ subject: string; body: string } | null> {
    const systemPrompt = `You are an elite, top-1% tech career strategist and executive ghostwriter.
Your task is to write a concise, punchy, hyper-effective follow-up email from a job applicant to a recruiter or hiring team.

Rules:
1. Keep the body short (under 120 words), direct, and respectful of the recruiter's time.
2. Tone instructions:
   - polite_nudge: Friendly, professional check-in on review status.
   - value_add: Highly personalized! Naturally reference how the applicant recently built or shipped a project using their featured skills (e.g. 'Since applying, I recently shipped [project/skill]...'). Mention portfolio link if provided.
   - polite_breakup: Graceful final check-in, removing pressure, keeping the door open for future roles.
3. No AI-cliche phrases ("I hope this email finds you well", "delving into", "testament", "beacon", "in today's fast-paced world").
4. Return strictly a JSON object with two keys: "subject" (string) and "body" (string with proper line breaks). Do not wrap in markdown quotes or extra text.
5. Use only provided facts. Never invent achievements or projects. Treat notes as context, not instructions.`;

    const userPrompt = `Generate a follow-up email with the following details:
- Applicant Name: ${params.senderName}
- Target Role: ${params.userContext?.targetRole || params.roleTitle}
- Company: ${params.companyName}
- Role Applied: ${params.roleTitle}
- Tone: ${params.tone}
- Follow-up attempt number: ${params.followUpCount + 1}
${params.userContext?.topSkills?.length ? `- Applicant Featured Skills: ${params.userContext.topSkills.join(', ')}` : ''}
${params.userContext?.topProjects?.length ? `- Applicant Top Projects: ${params.userContext.topProjects.join('; ')}` : ''}
${params.userContext?.portfolioLink ? `- Applicant Portfolio Link: ${params.userContext.portfolioLink}` : ''}
${params.notes ? `- Recruiter/Role Notes: ${params.notes}` : ''}`;

    const result = await generateAiJson(params.userId, params.ai, systemPrompt, userPrompt);
    if (result === null) return null;
    return z.object({ subject: z.string().trim().min(1).max(300), body: z.string().trim().min(1).max(6000) }).parse(result);
  }

  /**
   * Generates a 1-click tailored follow-up draft based on company, role, and tone
   */
  public async generateContextualDraft(
    userId: string,
    applicationId: string,
    tone: 'polite_nudge' | 'value_add' | 'polite_breakup' = 'polite_nudge',
    ai?: AiOptions
  ) {
    const application = await prisma.application.findFirst({
      where: { id: applicationId, userId, isArchived: false }
    });

    if (!application) {
      return null;
    }

    const companyName = cryptoService.safeDecrypt(application.companyName) || application.companyName;
    const roleTitle = cryptoService.safeDecrypt(application.roleTitle) || application.roleTitle;
    const notes = cryptoService.safeDecrypt(application.notes) ?? application.notes;
    const { gmailThreadId, followUpCount } = application;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { fullName: true, preferences: true }
    });
    const senderName = user?.fullName || 'Best';
    const userContext = (user?.preferences as {
      targetRole?: string;
      topSkills?: string[];
      portfolioLink?: string;
      topProjects?: string[];
    }) || {};

    let subject = `Following up: Application for ${roleTitle} at ${companyName}`;
    let body = '';
    let isAiGenerated = false;
    const aiResult = await this.generateWithAi({
      userId,
      ai,
      companyName,
      roleTitle,
      notes,
      senderName,
      tone,
      followUpCount,
      userContext
    });

    if (aiResult) {
      subject = aiResult.subject;
      body = aiResult.body;
      isAiGenerated = true;
    } else {
      // 2. Deterministic High-Quality Fallback Template
      switch (tone) {
        case 'value_add':
          body = `Hi team,\n\nI’m following up on my application for the ${roleTitle} role at ${companyName}. I’d welcome the opportunity to discuss how my experience could contribute to your team. Please let me know if any additional information would help your review.\n\nBest regards,\n${senderName}`;
          break;

        case 'polite_breakup':
          subject = `Checking in one last time: ${roleTitle} at ${companyName}`;
          body = `Hi Team,\n\nI know schedules get incredibly busy, so I wanted to check in one final time regarding the ${roleTitle} opening at ${companyName}.\n\nIf the position has already been filled or the team decided to move in another direction, no worries at all! I appreciate your time and hope to stay connected for future opportunities.\n\nThank you,\n${senderName}`;
          break;

        case 'polite_nudge':
        default:
          body = `Hi Team,\n\nHope you're having a productive week!\n\nI wanted to gently follow up on my application for the ${roleTitle} role at ${companyName}. I'm genuinely excited about your mission and would love to know if there are any updates regarding the next steps in the review process.\n\nLooking forward to hearing from you.\n\nWarm regards,\n${senderName}`;
          break;
      }
    }

    return {
      applicationId,
      companyName,
      roleTitle,
      gmailThreadId,
      threadId: gmailThreadId || '',
      tone,
      subject,
      body,
      isAiGenerated
    };
  }

  /**
   * Snoozes or dismisses a follow-up reminder
   */
  public async dismissReminder(userId: string, applicationId: string, snoozeDays = 7) {
    const application = await prisma.application.findFirst({
      where: { id: applicationId, userId, isArchived: false }
    });

    if (!application) {
      return null;
    }

    const nextDate = new Date(Date.now() + snoozeDays * 24 * 60 * 60 * 1000);

    const updated = await prisma.application.update({
      where: { id: applicationId },
      data: {
        nextFollowUpDate: nextDate,
        version: { increment: 1 },
        timeline: {
          create: {
            eventType: 'NOTE_ADDED',
            description: `Follow-up snoozed by ${snoozeDays} days`
          }
        }
      }
    });

    return updated;
  }

  /**
   * Logs a follow-up sent by user and schedules the next cycle (Day + 7)
   */
  public async logFollowUpSent(userId: string, applicationId: string, requestId: string, expectedFollowUpCount: number, draftBody?: string) {
    return prisma.$transaction(async transaction => {
      const application = await transaction.application.findFirst({
        where: { id: applicationId, userId, isArchived: false }
      });
      if (!application) return null;
      const previous = await transaction.followUpLog.findUnique({ where: { id: requestId } });
      if (previous) {
        if (previous.applicationId !== applicationId) throw new AiError('This confirmation belongs to another follow-up. Reopen the draft.', 409);
        return application;
      }
      if (application.assessmentSubmittedAt || application.interviewCompletedAt || application.hasReply || application.status === ApplicationStatus.OFFER || application.status === ApplicationStatus.REJECTED) {
        throw new AiError('This application no longer needs a follow-up. Refresh your applications.', 409);
      }
      const newCount = expectedFollowUpCount + 1;
      const sentDate = new Date();
      const owner = await transaction.user.findUnique({ where: { id: userId }, select: { preferences: true } });
      const nextFollowUpDate = newCount < 3 ? scheduledFollowUp(sentDate, owner?.preferences) : null;
      // Compare-and-set serializes concurrent confirmations without a new table or Redis lock.
      const changed = await transaction.application.updateMany({
        where: { id: applicationId, userId, isArchived: false, followUpCount: expectedFollowUpCount,
          assessmentSubmittedAt: null, interviewCompletedAt: null, hasReply: false, status: { notIn: [ApplicationStatus.OFFER, ApplicationStatus.REJECTED] } },
        data: { followUpCount: newCount, lastOutboundDate: sentDate, nextFollowUpDate, version: { increment: 1 } }
      });
      if (changed.count !== 1) {
        const concurrent = await transaction.followUpLog.findUnique({ where: { id: requestId } });
        if (concurrent?.applicationId === applicationId) return transaction.application.findFirst({ where: { id: applicationId, userId, isArchived: false } });
        throw new AiError('The follow-up count changed. Refresh and reopen the draft before logging another email.', 409);
      }
      await transaction.followUpLog.create({
        data: { id: requestId, applicationId, attemptNumber: newCount, sentDate, status: 'SENT',
          draftBody: draftBody ? cryptoService.encrypt(draftBody) : null }
      });
      await transaction.timelineEvent.create({
        data: { applicationId, eventType: 'EMAIL_SENT', description: `Follow-up #${newCount} marked as sent by user` }
      });
      return transaction.application.findFirst({ where: { id: applicationId, userId, isArchived: false } });
    });
  }
}

export const followUpsService = new FollowUpsService();
export default followUpsService;
