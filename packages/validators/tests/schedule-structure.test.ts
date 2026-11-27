import { describe, expect, it } from 'vitest';
import {
  dailyQuerySchema,
  patternKeySchema,
  scheduleGroupSchema,
  scheduleSettingsSchema,
  schedulingSettingsStepSchema,
  seatSplitsSchema,
  splitBreaksSchema,
} from '../src/index';

describe('schedule structure validators', () => {
  it('pattern keys are lowercase config keys', () => {
    expect(patternKeySchema.safeParse('command').success).toBe(true);
    expect(patternKeySchema.safeParse('Command').success).toBe(false);
    expect(scheduleGroupSchema.parse({ key: 'medic', label: ' Medic units ', patternKey: 'default', sort: '2' })).toEqual({
      key: 'medic', label: 'Medic units', patternKey: 'default', sort: 2,
    });
  });

  it('split times parse from text and must be in order between 0 and 48', () => {
    expect(splitBreaksSchema.parse('6, 18')).toEqual([6, 18]);
    expect(splitBreaksSchema.parse('12')).toEqual([12]);
    expect(splitBreaksSchema.safeParse('18, 6').success).toBe(false);
    expect(splitBreaksSchema.safeParse('0').success).toBe(false);
    expect(splitBreaksSchema.safeParse('').success).toBe(false);
    expect(splitBreaksSchema.safeParse('noon').success).toBe(false);
    expect(seatSplitsSchema.parse([{ label: 'AM / PM', breaks: '12' }])).toEqual([{ label: 'AM / PM', breaks: [12] }]);
  });

  it('settings: blank day start and blank limits mean none', () => {
    expect(scheduleSettingsSchema.parse({ dayStart: '', claimMaxHours: { career_full_time: '12', career_part_time: '' } })).toEqual({
      dayStart: null,
      claimMaxHours: { career_full_time: 12, career_part_time: null },
    });
    expect(scheduleSettingsSchema.safeParse({ dayStart: '6:00', claimMaxHours: {} }).success).toBe(false);
    expect(scheduleSettingsSchema.safeParse({ dayStart: '06:00', claimMaxHours: { career_full_time: '60' } }).success).toBe(false);
    expect(schedulingSettingsStepSchema.safeParse({ dayStart: '06:00', claimMaxHours: { career_full_time: '12' } }).success).toBe(true);
  });

  it('daily query falls back to defaults on bad input', () => {
    expect(dailyQuerySchema.parse({ view: 'year', date: 'x', group: 'nope', hide: 'events,bogus' })).toEqual({
      view: 'day', date: undefined, group: null, unit: null, hide: ['events'],
    });
  });
});
