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

function fetchHomeData({
  kind,
  userId,
  latestUserId,
  force,
  request,
  onSuccess,
  onError,
  onFinally,
}) {
  if (!userId) return;
  const entry = startHomeRequest(kind, userId, request, { force });
  const isActive = () => isCurrentHomeRequest(kind, userId, entry) && latestUserId.current === userId;
  entry.promise
    .then((res) => { if (isActive()) onSuccess(res); })
    .catch(() => { if (isActive()) onError?.(); })
    .finally(() => { if (isActive()) onFinally?.(); });
}

const HOME_RESOURCES = {
  problems: {
    request: () => axios.get('/api/problems'),
    before: (state) => state.setProblemsLoading(true),
    onSuccess: (res, state) => state.setProblems(res.data),
    onFinally: (state) => state.setProblemsLoading(false),
  },
  attempts: {
    request: () => axios.get('/api/attempts/last5', AUTH),
    onSuccess: (res, state) => state.setAttemptSummaries(res.data?.summaries || {}),
    onError: (state) => state.setAttemptSummaries({}),
  },
  progress: {
    request: () => axios.get('/api/progress/summary', AUTH),
    onSuccess: (res, state) => state.setUserProgress(idsToMap(res.data?.problemIds)),
    onError: (state) => state.setUserProgress({}),
  },
  missions: {
    request: () => axios.get('/api/curriculum/me', AUTH),
    onSuccess: (res, state) => state.setCurr(normalizeCurriculum(res.data)),
    // A failed request is not "no grade set": keep what we had and flag the error so the page can offer a retry.
    onError: (state) => state.setCurr((prev) => (prev ? { ...prev, error: true } : { grade: null, skills: [], error: true })),
  },
};

function loadHomeResource(kind, { userId, latestUserId, state, force }) {
  if (!userId) return;
  const resource = HOME_RESOURCES[kind];
  resource.before?.(state.current);
  fetchHomeData({
    kind,
    userId,
    latestUserId,
    force,
    request: resource.request,
    onSuccess: (res) => resource.onSuccess(res, state.current),
    onError: () => resource.onError?.(state.current),
    onFinally: resource.onFinally ? () => resource.onFinally(state.current) : undefined,
  });
}

function syncHomeUser(previousUserId, userId, state, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary) {
  if (previousUserId.current !== userId) {
    clearHomeRequestCache();
    previousUserId.current = userId;
  }
  if (userId) {
    fetchProblems();
    fetchAllAttemptSummaries();
    fetchProgressSummary();
  } else {
    state.current.setProblemsLoading(true);
    state.current.setAttemptSummaries({});
    state.current.setUserProgress({});
  }
}

function syncHomeMissions(userId, state, fetchMissions) {
  if (userId) fetchMissions();
  else state.current.setCurr(null);
}

function syncFilteredProblems(user, problems, scopedSkill, state) {
  if (!user) return;
  state.current.setFilteredProblems(shuffleArray(selectProblems(problems, user, scopedSkill)));
}

function useHomeState() {
  const [problems, setProblems] = useState([]);
  const [filteredProblems, setFilteredProblems] = useState([]);
  const [problemsLoading, setProblemsLoading] = useState(true);
  const [attemptSummaries, setAttemptSummaries] = useState({});
  const [userProgress, setUserProgress] = useState({});
  const [curr, setCurr] = useState(null); // { grade, skills } from /api/curriculum/me (null until loaded)
  const state = useRef(null);
  state.current = {
    setProblems,
    setProblemsLoading,
    setFilteredProblems,
    setAttemptSummaries,
    setUserProgress,
    setCurr,
  };
  return {
    problems,
    filteredProblems,
    problemsLoading,
    attemptSummaries,
    setAttemptSummaries,
    userProgress,
    setUserProgress,
    curr,
    state,
  };
}

function useHomeFetchers(userId, latestUserId, state) {
  const fetchProblems = useCallback(
    ({ force = false } = {}) => loadHomeResource('problems', { userId, latestUserId, state, force }),
    [userId, latestUserId, state],
  );
  const fetchAllAttemptSummaries = useCallback(
    ({ force = false } = {}) => loadHomeResource('attempts', { userId, latestUserId, state, force }),
    [userId, latestUserId, state],
  );
  const fetchProgressSummary = useCallback(
    ({ force = false } = {}) => loadHomeResource('progress', { userId, latestUserId, state, force }),
    [userId, latestUserId, state],
  );
  const fetchMissions = useCallback(
    ({ force = false } = {}) => loadHomeResource('missions', { userId, latestUserId, state, force }),
    [userId, latestUserId, state],
  );
  return { fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary, fetchMissions };
}

/** Server state for the home screen: problems, attempt history, progress and the grade's missions. */
export function useHomeData(user, scopedSkill) {
  const userId = user?.id ?? (user ? 'user' : null); // primitive: a new user object with the same id must not refetch
  const latestUserId = useRef(userId);
  latestUserId.current = userId;
  const previousUserId = useRef(userId);
  const {
    problems,
    filteredProblems,
    problemsLoading,
    attemptSummaries,
    setAttemptSummaries,
    userProgress,
    setUserProgress,
    curr,
    state,
  } = useHomeState();
  const { fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary, fetchMissions } = useHomeFetchers(
    userId,
    latestUserId,
    state,
  );

  useEffect(() => {
    syncHomeUser(previousUserId, userId, state, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary);
  }, [userId, state, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary]);

  useEffect(() => syncHomeMissions(userId, state, fetchMissions), [userId, state, fetchMissions]);

  useEffect(() => syncFilteredProblems(user, problems, scopedSkill, state), [user, problems, scopedSkill, state]);

  return {
    filteredProblems, problemsLoading, attemptSummaries, setAttemptSummaries, userProgress, setUserProgress,
    curr, fetchProblems, fetchAllAttemptSummaries, fetchProgressSummary, fetchMissions,
  };
}
