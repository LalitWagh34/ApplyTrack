/**
 * Follow-Ups Validation Schemas (Fastify JSON Schemas)
 */

export const generateDraftSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', format: 'uuid' }
    }
  },
  body: {
    type: 'object',
    properties: {
      ai: { type: 'object', additionalProperties: true },
      tone: {
        type: 'string',
        enum: ['polite_nudge', 'value_add', 'polite_breakup'],
        default: 'polite_nudge'
      }
    }
  }
};

export const dismissReminderSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', format: 'uuid' }
    }
  },
  body: {
    type: 'object',
    properties: {
      snoozeDays: { type: 'integer', minimum: 1, maximum: 30, default: 7 },
      expectedVersion: { type: 'integer', minimum: 0 }
    }
  }
};

export const logSentSchema = {
  params: {
    type: 'object',
    required: ['id'],
    properties: {
      id: { type: 'string', format: 'uuid' }
    }
  },
  body: {
    type: 'object',
    required: ['requestId', 'expectedFollowUpCount'],
    properties: {
      draftBody: { type: 'string', maxLength: 6000 },
      requestId: { type: 'string', format: 'uuid' },
      expectedFollowUpCount: { type: 'integer', minimum: 0 },
      expectedVersion: { type: 'integer', minimum: 0 }
    }
  }
};
