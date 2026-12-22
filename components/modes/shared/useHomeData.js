"use client";
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { selectProblems, shuffleArray, idsToMap, normalizeCurriculum } from './homeLogic';

const AUTH = { withCredentials: true };
const REQUEST_KINDS = ['problems', 'attempts', 'progress', 'missions'];
const inFlight = Object.fromEntries(REQUEST_KINDS.map((kind) => [kind, new Map()]));

export function startHomeRequest(kind, userId, request, { force = false } = {}) {
  const requests = inFlight[kind];
  if (!requests) throw new Error(`Unknown home request: ${kind}`);
  const existing = requests.get(userId);
  if (existing && !force && !existing.settled) return existing;
  if (existing?.settled) requests.delete(userId);

  const entry = { promise: Promise.resolve().then(request), settled: false };
  requests.set(userId, entry);
  const clear = () => { if (requests.get(userId) === entry) requests.delete(userId); };
  // Keep the token current through consumer reactions; settled entries are replaced on retry.
  const settle = () => {
    entry.settled = true;
    setTimeout(clear, 0);
  };
  entry.promise.then(settle, settle);
  return entry;
}

export function clearHomeRequestCache() {
  for (const requests of Object.values(inFlight)) requests.clear();
}

export function isCurrentHomeRequest(kind, userId, entry) {
  return inFlight[kind]?.get(userId) === entry;
}

/** Server state for the home screen: problems, attempt history, progress and the grade's missions. */
export function useHomeData(user, scopedSkill) {
  const userId = user?.id ?? (user ? 'user' : null); // primitive: a new user object with the same id must not refetch
  const latestUserId = useRef(userId);
  latestUserId.current = userId;
  const previousUserId = useRef(userId);
  const [problems, setProblems] = useState([]);
  const [filteredProblems, setFilteredProblems] = useState([]);
  const [problemsLoading, setProblemsLoading] = useState(true);
  const [attemptSummaries, setAttemptSummaries] = useState({});
  const [userProgress, setUserProgress] = useState({});
  const [curr, setCurr] = useState(null); // { grade, skills } from /api/curriculum/me (null until loaded)

  const fetchProblems = useCallback(({ force = false } = {}) => {
    if (!userId) return;
    setProblemsLoading(true);
    const request = startHomeRequest('problems', userId, () => axios.get('/api/problems'), { force });
    request.promise
      .then((res) => {
        if (isCurrentHomeRequest('problems', userId, request) && latestUserId.current === userId) setProblems(res.data);
      })
      .catch(() => {})
      .finally(() => {
        if (isCurrentHomeRequest('problems', userId, request) && latestUserId.current === userId) setProblemsLoading(false);
      });
  }, [userId]);

  const fetchAllAttemptSummaries = useCallback(({ force = false } = {}) => {
    if (!userId) return;
    const request = startHomeRequest('attempts', userId, () => axios.get('/api/attempts/last5', AUTH), { force });
    request.promise
      .then((res) => {
        if (isCurrentHomeRequest('attempts', userId, request) && latestUserId.current === userId) {
          setAttemptSummaries(res.data?.summaries || {});
        }
      })
      .catch(() => {
        if (isCurrentHomeRequest('attempts', userId, request) && latestUserId.current === userId) setAttemptSummaries({});
      });
  }, [userId]);

  const fetchProgressSummary = useCallback(({ force = false } = {}) => {
    if (!userId) return;
    const request = startHomeRequest('progress', userId, () => axios.get('/api/progress/summary', AUTH), { force });
    request.promise
      .then((res) => {
        if (isCurrentHomeRequest('progress', userId, request) && latestUserId.current === userId) {
          setUserProgress(idsToMap(res.data?.problemIds));
        }
      })
      .catch(() => {
        if (isCurrentHomeRequest('progress', userId, request) && latestUserId.current === userId) setUserProgress({});
      });
  }, [userId]);

  const fetchMissions = useCallback(({ force = false } = {}) => {
    if (!userId) return;
    const request = startHomeRequest('missions', userId, () => axios.get('/api/curriculum/me', AUTH), { force });
    request.promise
      .then((r) => {
        if (isCurrentHomeRequest('missions', userId, request) && latestUserId.current === userId) setCurr(normalizeCurriculum(r.data));
      })
      // A failed request is not "no grade set": keep what we had and flag the error so the page can offer a retry.
      .catch(() => {
        if (isCurrentHomeRequest('missions', userId, request) && latestUserId.current === userId) {
          setCurr((prev) => (prev ? { ...prev, error: true } : { grade: null, skills: [], error: true }));
        }
      });
  }, [userId]);

  useEffect(() => {
    if (previousUserId.current !== userId) {
      clearHomeRequestCache();
      previousUserId.current = userId;
    }
    if (userId) {
      fetchProblems();
      fetchAllAttemptSummaries();
      fetchProgressSummary();
    } else {
      setProblemsLoading(true);
      setAttemptSummaries({});
      setUserProgress({});
    }
  }, [userId, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary]);

  useEffect(() => { if (userId) fetchMissions(); else setCurr(null); }, [userId, fetchMissions]);

  useEffect(() => {
    if (!user) return;
    setFilteredProblems(shuffleArray(selectProblems(problems, user, scopedSkill)));
  }, [user, problems, scopedSkill]);

  return {
    filteredProblems, problemsLoading, attemptSummaries, setAttemptSummaries, userProgress, setUserProgress,
    curr, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary, fetchMissions,
  };
}
