import test from 'node:test';
import assert from 'node:assert/strict';
import { profileUpdateSchema, avatarSchema } from './profile.schemas.js';
import { followUpCadenceDays, nextFollowUpDate } from '../../services/followup-cadence.js';

test('profile fields reject malformed types, unsupported cadences, oversized photos and unsafe links', () => {
  for (const value of [{ fullName: ' ' }, { fullName: 4 }, { topSkills: 'React' }, { topProjects: [2] }, { followUpCadenceDays: -1 }, { followUpCadenceDays: 100 }, { notificationsEnabled: 'yes' }, { portfolioLink: 'javascript:alert(1)' }, { userId: 'someone-else' }, { avatarUrl: 'data:image/svg+xml;base64,AAAA' }, { avatarUrl: 'a'.repeat(180001) }]) assert.equal(profileUpdateSchema.safeParse(value).success, false);
  assert.deepEqual(profileUpdateSchema.parse({ fullName: ' Alex ', topSkills: ['React'], followUpCadenceDays: 10 }), { fullName: 'Alex', topSkills: ['React'], followUpCadenceDays: 10 });
  assert.equal(avatarSchema.safeParse('https://provider.example/photo.png').success, true);
  assert.equal(avatarSchema.safeParse('https://name:password@provider.example/photo').success, false);
});

test('follow-up cadence affects future dates and invalid legacy preferences fall back to seven days', () => {
  const base = new Date('2026-11-30T10:00:00Z');
  for (const days of [4, 7, 10, 14]) assert.equal(nextFollowUpDate(base, { followUpCadenceDays: days }).getTime(), base.getTime() + days * 86400000);
  for (const value of [null, {}, { followUpCadenceDays: '14' }, { followUpCadenceDays: 0 }]) assert.equal(followUpCadenceDays(value), 7);
  assert.equal(base.toISOString(), '2026-11-30T10:00:00.000Z');
});

test('the welcome tour accepts only a completion marker and cannot reset another account preference', () => {
  assert.deepEqual(profileUpdateSchema.parse({ onboardingCompleted: true }), { onboardingCompleted: true });
  for (const value of [{ onboardingCompleted: false }, { onboardingCompleted: 'true' }, { onboardingCompleted: null }, { onboardingCompleted: true, userId: 'other' }]) {
    assert.equal(profileUpdateSchema.safeParse(value).success, false);
  }
});
