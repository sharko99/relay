import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useGuides } from '@/stores/guides';
import { CATEGORIES, GUIDES, guideForFeature } from '../content';

describe('guide catalog', () => {
  it('every guide has an id, a page, and a known category', () => {
    const categories = new Set(CATEGORIES.map((c) => c.id));
    for (const guide of GUIDES) {
      expect(guide.id).toBeTruthy();
      expect(guide.pages.length).toBeGreaterThan(0);
      expect(categories.has(guide.category)).toBe(true);
      for (const page of guide.pages) {
        expect(page.title).toBeTruthy();
        expect(page.body).toBeTruthy();
      }
    }
  });

  it('guide ids are unique', () => {
    const ids = GUIDES.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('first-open feature keys are unique', () => {
    const keys = GUIDES.map((g) => g.firstOpen).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('contains no em dashes in copy', () => {
    for (const guide of GUIDES) {
      expect(guide.title).not.toContain('—');
      expect(guide.summary).not.toContain('—');
      for (const page of guide.pages) {
        expect(page.body).not.toContain('—');
        for (const point of page.points ?? []) expect(point).not.toContain('—');
      }
    }
  });
});

describe('guides store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // close() clears any pending auto-open timer, isolating each test.
    useGuides.getState().close();
    useGuides.setState({ activeId: null, seen: new Set() });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('auto-opens a feature guide once, after a delay, then not again', () => {
    const guide = guideForFeature('webhook');
    expect(guide).toBeDefined();

    useGuides.getState().maybeAutoOpen('webhook');
    // Not immediate — it waits a beat so it reads as a deliberate popup.
    expect(useGuides.getState().activeId).toBeNull();
    vi.advanceTimersByTime(1000);
    expect(useGuides.getState().activeId).toBe(guide?.id);

    // Dismissing marks it seen and closes.
    useGuides.getState().dismiss();
    expect(useGuides.getState().activeId).toBeNull();
    expect(useGuides.getState().hasSeen(guide?.id ?? '')).toBe(true);

    // A second first-open is a no-op.
    useGuides.getState().maybeAutoOpen('webhook');
    vi.advanceTimersByTime(1000);
    expect(useGuides.getState().activeId).toBeNull();
  });

  it('a manual open cancels a pending auto-open and shows immediately', () => {
    useGuides.getState().maybeAutoOpen('webhook');
    useGuides.getState().open('welcome');
    expect(useGuides.getState().activeId).toBe('welcome');
    // The scheduled webhook guide was dropped.
    vi.advanceTimersByTime(1000);
    expect(useGuides.getState().activeId).toBe('welcome');
  });

  it('does not schedule over an already-open guide', () => {
    useGuides.getState().open('welcome');
    useGuides.getState().maybeAutoOpen('webhook');
    vi.advanceTimersByTime(1000);
    expect(useGuides.getState().activeId).toBe('welcome');
  });

  it('ignores an unknown guide id', () => {
    useGuides.getState().open('does-not-exist');
    expect(useGuides.getState().activeId).toBeNull();
  });
});
