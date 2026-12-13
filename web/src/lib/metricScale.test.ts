import { describe, expect, it } from 'vitest';

import {
  formatDurationShort,
  formatFpsLabel,
  parseFpsInput,
  parseTimecodeToSeconds,
  parseWindowInput,
} from './metricScale';

describe('parseTimecodeToSeconds', () => {
  it('parses MM:SS, HH:MM:SS, suffixed seconds, and plain seconds', () => {
    expect(parseTimecodeToSeconds('00:00.000')).toBe(0);
    expect(parseTimecodeToSeconds('01:23.5')).toBeCloseTo(83.5, 6);
    expect(parseTimecodeToSeconds('01:23.500')).toBeCloseTo(83.5, 6);
    expect(parseTimecodeToSeconds('01:23.1234')).toBeCloseTo(83.1234, 6);
    expect(parseTimecodeToSeconds('1:02:03.25')).toBeCloseTo(3723.25, 6);
    expect(parseTimecodeToSeconds('0:10')).toBe(10);
    expect(parseTimecodeToSeconds('83.5s')).toBeCloseTo(83.5, 6);
    expect(parseTimecodeToSeconds('12S')).toBe(12);
    expect(parseTimecodeToSeconds('0.5sec')).toBeCloseTo(0.5, 6);
    expect(parseTimecodeToSeconds('42.125')).toBeCloseTo(42.125, 6);
    expect(parseTimecodeToSeconds('  01:05.25  ')).toBeCloseTo(65.25, 6);
  });

  it('rejects empty, negative, out-of-range, and malformed values', () => {
    expect(parseTimecodeToSeconds('')).toBeNull();
    expect(parseTimecodeToSeconds('   ')).toBeNull();
    expect(parseTimecodeToSeconds('-1s')).toBeNull();
    expect(parseTimecodeToSeconds('-5')).toBeNull();
    expect(parseTimecodeToSeconds('00:60.000')).toBeNull();
    expect(parseTimecodeToSeconds('00:75.000')).toBeNull();
    expect(parseTimecodeToSeconds('1:65:00')).toBeNull();
    expect(parseTimecodeToSeconds('1:00:60')).toBeNull();
    expect(parseTimecodeToSeconds('abc')).toBeNull();
    expect(parseTimecodeToSeconds('12abc')).toBeNull();
    expect(parseTimecodeToSeconds('1:2:3:4')).toBeNull();
  });
});

describe('parseWindowInput', () => {
  it('parses frame numbers and explicit timestamps in frame mode with fps', () => {
    const options = { mode: 'frame' as const, fps: 24 };

    expect(parseWindowInput('510', options)).toBe(510);
    expect(parseWindowInput('f510', options)).toBe(510);
    expect(parseWindowInput('#510', options)).toBe(510);
    expect(parseWindowInput('510f', options)).toBe(510);
    expect(parseWindowInput('00:25.000', options)).toBe(600);
    expect(parseWindowInput('25s', options)).toBe(600);
    expect(parseWindowInput('01:00:00.000', options)).toBe(86400);
    expect(parseWindowInput('9999', options)).toBe(9999);
    expect(parseWindowInput('83.5', options)).toBeNull();
    expect(parseWindowInput('-5', options)).toBeNull();
  });

  it('parses timestamps, plain seconds, and explicit frame syntax in time mode with fps', () => {
    const options = { mode: 'time' as const, fps: 24 };

    expect(parseWindowInput('00:25.000', options)).toBe(600);
    expect(parseWindowInput('25.5', options)).toBe(612);
    expect(parseWindowInput('83.5s', options)).toBe(2004);
    expect(parseWindowInput('f510', options)).toBe(510);
    expect(parseWindowInput('#510', options)).toBe(510);
    expect(parseWindowInput('510f', options)).toBe(510);
    expect(parseWindowInput('510F', options)).toBe(510);
    expect(parseWindowInput('00:75.000', options)).toBeNull();
  });

  it('rounds fractional frame rates accurately', () => {
    expect(parseWindowInput('00:10.000', { mode: 'time', fps: 23.976 })).toBe(240);
    expect(parseWindowInput('00:10.000', { mode: 'frame', fps: 23.976 })).toBe(240);
  });

  it('accepts only frame numbers when fps is null', () => {
    expect(parseWindowInput('510', { mode: 'frame', fps: null })).toBe(510);
    expect(parseWindowInput('f510', { mode: 'frame', fps: null })).toBe(510);
    expect(parseWindowInput('#510', { mode: 'time', fps: null })).toBe(510);
    expect(parseWindowInput('00:25.000', { mode: 'frame', fps: null })).toBeNull();
    expect(parseWindowInput('25s', { mode: 'frame', fps: null })).toBeNull();
    expect(parseWindowInput('25.5', { mode: 'time', fps: null })).toBeNull();
  });
});

describe('formatDurationShort', () => {
  it('formats sub-minute, multi-minute, and multi-hour durations', () => {
    expect(formatDurationShort(2.0833)).toBe('2.08s');
    expect(formatDurationShort(0.0416)).toBe('0.04s');
    expect(formatDurationShort(83.5)).toBe('1m 23.5s');
    expect(formatDurationShort(3723)).toBe('1h 02m 03s');
    expect(formatDurationShort(-1)).toBe('0.00s');
    expect(formatDurationShort(Number.NaN)).toBe('0.00s');
  });
});

describe('parseFpsInput', () => {
  it('parses integer, float, and rational num/den frame rates', () => {
    expect(parseFpsInput('24')).toBe(24);
    expect(parseFpsInput('60')).toBe(60);
    expect(parseFpsInput('23.976')).toBeCloseTo(23.976, 6);
    expect(parseFpsInput('59.94')).toBeCloseTo(59.94, 6);
    expect(parseFpsInput('  29.97 fps  ')).toBeCloseTo(29.97, 6);
    expect(parseFpsInput('24000/1001')).toBeCloseTo(24000 / 1001, 6);
    expect(parseFpsInput('30000 / 1001')).toBeCloseTo(30000 / 1001, 6);
    expect(parseFpsInput('60000/1001 fps')).toBeCloseTo(60000 / 1001, 6);
  });

  it('rejects empty, zero, negative, divide-by-zero, and malformed values', () => {
    expect(parseFpsInput('')).toBeNull();
    expect(parseFpsInput('   ')).toBeNull();
    expect(parseFpsInput('0')).toBeNull();
    expect(parseFpsInput('-24')).toBeNull();
    expect(parseFpsInput('24000/0')).toBeNull();
    expect(parseFpsInput('0/1001')).toBeNull();
    expect(parseFpsInput('24/1/2')).toBeNull();
    expect(parseFpsInput('abc')).toBeNull();
    expect(parseFpsInput('/1001')).toBeNull();
    expect(parseFpsInput('24000/')).toBeNull();
  });

  it('formats FPS labels compactly', () => {
    expect(formatFpsLabel(null)).toBe('FPS: Off');
    expect(formatFpsLabel(60)).toBe('60 fps');
    expect(formatFpsLabel(24000 / 1001)).toBe('23.976 fps');
    expect(formatFpsLabel(59.94)).toBe('59.94 fps');
  });
});
