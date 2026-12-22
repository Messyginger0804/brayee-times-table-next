// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
vi.mock('axios', () => ({ default: { get: vi.fn() } }));
import axios from 'axios';
import {
  clearHomeRequestCache,
  isCurrentHomeRequest,
  startHomeRequest,
  useHomeData,
} from '../components/modes/shared/useHomeData';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('home request coordination', () => {
  afterEach(() => clearHomeRequestCache());

  it('deduplicates concurrent requests per user', () => {
    const request = vi.fn(() => Promise.resolve({ data: 'home' }));
    const first = startHomeRequest('attempts', 'user-a', request);
    const second = startHomeRequest('attempts', 'user-a', request);

    expect(second).toBe(first);
    expect(request).not.toHaveBeenCalled();
    return first.promise.then(() => expect(request).toHaveBeenCalledOnce());
  });

  it('keeps users isolated and rejects late responses after a switch', async () => {
    const requests = new Map();
    const request = vi.fn((userId) => new Promise((resolve) => requests.set(userId, resolve)));
    const oldUser = startHomeRequest('progress', 'user-a', () => request('user-a'));
    clearHomeRequestCache();
    const newUser = startHomeRequest('progress', 'user-b', () => request('user-b'));

    await Promise.resolve();
    requests.get('user-a')({ data: 'old' });
    requests.get('user-b')({ data: 'new' });
    expect(isCurrentHomeRequest('progress', 'user-a', oldUser)).toBe(false);
    expect(isCurrentHomeRequest('progress', 'user-b', newUser)).toBe(true);
    await Promise.all([oldUser.promise, newUser.promise]);
  });

  it('force-refreshes instead of reusing an in-flight request', async () => {
    const request = vi.fn(() => Promise.resolve({ data: 'fresh' }));
    const initial = startHomeRequest('missions', 'user-a', request);
    const refreshed = startHomeRequest('missions', 'user-a', request, { force: true });

    expect(refreshed).not.toBe(initial);
    await Promise.all([initial.promise, refreshed.promise]);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('evicts rejected requests so a later load can retry', async () => {
    const request = vi.fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ data: 'recovered' });
    const failed = startHomeRequest('problems', 'user-a', request);
    await expect(failed.promise).rejects.toThrow('temporary failure');

    const retried = startHomeRequest('problems', 'user-a', request);
    await retried.promise;
    expect(retried).not.toBe(failed);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('applies resolved home data to mounted hook state', async () => {
    axios.get.mockImplementation((url) => {
      if (url === '/api/problems') return Promise.resolve({ data: [{ id: 'p1', problem: '2 x 3' }] });
      if (url === '/api/attempts/last5') return Promise.resolve({ data: { summaries: { '2026-01-01': 2 } } });
      if (url === '/api/progress/summary') return Promise.resolve({ data: { problemIds: ['p1'] } });
      return Promise.resolve({ data: { grade: '2', skills: [] } });
    });
    let api;
    const user = { id: 'user-a', level: 2 };
    const Harness = () => { api = useHomeData(user); return null; };
    const root = createRoot(document.createElement('div'));

    await act(async () => { root.render(h(Harness)); });

    expect(api.problemsLoading).toBe(false);
    expect(api.filteredProblems).toEqual([{ id: 'p1', problem: '2 x 3' }]);
    expect(api.attemptSummaries).toEqual({ '2026-01-01': 2 });
    expect(api.userProgress).toEqual({ p1: true });
    expect(api.curr).toEqual({ grade: '2', skills: [] });
  });

  it('discards a late old-user response after a mounted user switch', async () => {
    const problemResolvers = [];
    axios.get.mockImplementation((url) => {
      if (url === '/api/problems') {
        return new Promise((resolve) => problemResolvers.push(resolve));
      }
      if (url === '/api/attempts/last5') return Promise.resolve({ data: { summaries: {} } });
      if (url === '/api/progress/summary') return Promise.resolve({ data: { problemIds: [] } });
      return Promise.resolve({ data: { grade: null, skills: [] } });
    });
    const users = {
      a: { id: 'user-a', level: 2 },
      b: { id: 'user-b', level: 2 },
    };
    let api;
    const Harness = ({ selected }) => { api = useHomeData(users[selected]); return null; };
    const root = createRoot(document.createElement('div'));

    await act(async () => { root.render(h(Harness, { selected: 'a' })); });
    await act(async () => { root.render(h(Harness, { selected: 'b' })); });
    expect(problemResolvers).toHaveLength(2);

    await act(async () => { problemResolvers[0]({ data: [{ id: 'old', problem: '2 x 3' }] }); });
    expect(api.filteredProblems).toEqual([]);
    await act(async () => { problemResolvers[1]({ data: [{ id: 'new', problem: '3 x 4' }] }); });
    expect(api.filteredProblems).toEqual([{ id: 'new', problem: '3 x 4' }]);
  });
});
