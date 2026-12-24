import { useState, useEffect, useRef } from 'react';
import {
  uploadAudio,
  advancePublicPatient,
  getApiError,
  getExercises,
  isConflict,
  skipExercise,
} from '../api/client';
import {
  validateRecording,
  type RecordingAttempts,
  type RecordingQuality,
  type RejectReason,
} from '../utils/audioCapture';
import type { RecordingDeviceInfo } from '../utils/deviceInfo';
import type { Exercise, PatientPublic } from '../types';

export function getMinDuration(exerciseId: string): number {
  if (exerciseId === 'happy_birthday') return 6;
  if (exerciseId === 'phrase') return 2;
  return 2;
}

export function useExerciseSession(
  token: string,
  phase: 'PRE_OP' | 'POST_OP',
  onComplete: (patient: PatientPublic) => void,
  completedExerciseIds: string[] = [],
  /** The server refused with 409: what this page shows is outdated. */
  onConflict: (message?: string) => void = () => {},
  /** Sent along so that the server refuses recordings meant for another visit. */
  visitId?: string,
) {
  const [exercises, setExercises] = useState<Exercise[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [currentBlob, setCurrentBlob] = useState<Blob | null>(null);
  const [currentDeviceInfo, setCurrentDeviceInfo] = useState<RecordingDeviceInfo | null>(null);
  const [currentQuality, setCurrentQuality] = useState<RecordingQuality | null>(null);
  // Every recording made for the current exercise and why the ones not kept
  // were dropped; sent with its upload or skip, reset per exercise.
  const attemptsRef = useRef<RecordingAttempts>({ attempt_count: 0, rejected_attempts: [] });
  const [isUploading, setIsUploading] = useState(false);
  const [isSkipping, setIsSkipping] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [audioQualityError, setAudioQualityError] = useState<string | null>(null);
  const [skipError, setSkipError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [completedIds, setCompletedIds] = useState<string[]>(completedExerciseIds);
  const [qualityFailCount, setQualityFailCount] = useState(0);
  const [isFinishing, setIsFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  useEffect(() => {
    getExercises().then((data) => {
      setExercises(data);
      const firstIncomplete = data.findIndex(
        (ex) => !completedExerciseIds.includes(ex.exercise_id)
      );
      setCurrentIndex(firstIncomplete >= 0 ? firstIncomplete : 0);
      setIsLoading(false);
    });
  // completedExerciseIds is stable (set once from the API response on page load)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logRejected = (reason: RejectReason, quality?: RecordingQuality | null) => {
    attemptsRef.current.rejected_attempts.push({
      reason,
      at: new Date().toISOString(),
      ...(quality ? { quality } : {}),
    });
  };

  const handleRecordingComplete = async (blob: Blob, deviceInfo: RecordingDeviceInfo) => {
    setCurrentBlob(blob.size > 0 ? blob : null);
    setCurrentDeviceInfo(deviceInfo);
    setAudioQualityError(null);
    attemptsRef.current.attempt_count += 1;

    const exerciseId = exercises[currentIndex]?.exercise_id ?? '';
    const { error, reason, quality } = await validateRecording(blob, getMinDuration(exerciseId));
    setCurrentQuality(quality);
    if (error) {
      logRejected(reason ?? 'too_quiet', quality);
      setAudioQualityError(error);
      setQualityFailCount((prev) => prev + 1);
    }
  };

  const handleRecordingError = (message: string, reason: RejectReason = 'mic_error') => {
    attemptsRef.current.attempt_count += 1;
    logRejected(reason);
    setCurrentBlob(null);
    setCurrentDeviceInfo(null);
    setCurrentQuality(null);
    setAudioQualityError(message);
  };

  const clearRecording = () => {
    setCurrentBlob(null);
    setCurrentDeviceInfo(null);
    setCurrentQuality(null);
    setAudioQualityError(null);
    setSkipError(null);
  };

  // A usable recording the patient throws away still counts: it shows how
  // often patients were unsure of a take, not only how often it failed.
  const logDiscardedIfUsable = () => {
    if (currentBlob && !audioQualityError) logRejected('discarded', currentQuality);
  };

  // "Neu aufnehmen" in the recorder.
  const handleRecordingReset = () => {
    logDiscardedIfUsable();
    clearRecording();
  };

  const getNextIncompleteIndex = (startIndex: number, completedSet: Set<string>) => {
    for (let i = startIndex; i < exercises.length; i += 1) {
      if (!completedSet.has(exercises[i].exercise_id)) return i;
    }
    return -1;
  };

  const finish = async () => {
    setIsFinishing(true);
    setFinishError(null);
    try {
      onComplete(await advancePublicPatient(token));
    } catch (err) {
      if (isConflict(err)) onConflict(getApiError(err));
      else setFinishError('Die Aufnahme konnte nicht abgeschlossen werden. Bitte versuchen Sie es erneut.');
    } finally {
      setIsFinishing(false);
    }
  };

  const moveToNextIncomplete = async (completedSet: Set<string>) => {
    const nextIndex = getNextIncompleteIndex(currentIndex + 1, completedSet);

    if (nextIndex === -1) {
      await finish();
      return;
    }

    setCurrentIndex(nextIndex);
    setQualityFailCount(0);
    attemptsRef.current = { attempt_count: 0, rejected_attempts: [] };
    clearRecording();
  };

  const hasNextIncomplete =
    getNextIncompleteIndex(currentIndex + 1, new Set(completedIds)) !== -1;

  const handleNext = async () => {
    if (!currentBlob || audioQualityError || exercises.length === 0) return;

    setSkipError(null);
    setUploadError(null);
    setIsUploading(true);
    try {
      const exerciseId = exercises[currentIndex].exercise_id;
      const deviceInfo = {
        ...currentDeviceInfo,
        // Measured levels, kept with the recording to tune the limits later.
        ...(currentQuality ? { quality: currentQuality } : {}),
      };
      await uploadAudio(token, currentBlob, exerciseId, visitId, deviceInfo, attemptsRef.current);

      const nextCompleted = new Set(completedIds);
      nextCompleted.add(exerciseId);
      setCompletedIds(Array.from(nextCompleted));
      await moveToNextIncomplete(nextCompleted);
    } catch (err) {
      if (isConflict(err)) onConflict(getApiError(err));
      else setUploadError('Fehler beim Hochladen. Bitte versuchen Sie es erneut.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleSkip = async () => {
    if (exercises.length === 0) return;

    const exerciseId = exercises[currentIndex].exercise_id;
    setIsSkipping(true);
    setSkipError(null);

    logDiscardedIfUsable();
    try {
      await skipExercise(token, {
        phase,
        session_id: visitId,
        exercise_id: exerciseId,
        recording_attempts: attemptsRef.current,
      });
    } catch (err) {
      // The server only completes the visit once it knows about every skip.
      if (isConflict(err)) onConflict(getApiError(err));
      else setSkipError('Überspringen fehlgeschlagen. Bitte prüfen Sie Ihre Verbindung.');
      setIsSkipping(false);
      return;
    }

    const nextCompleted = new Set(completedIds);
    nextCompleted.add(exerciseId);
    setCompletedIds(Array.from(nextCompleted));

    try {
      await moveToNextIncomplete(nextCompleted);
    } finally {
      setIsSkipping(false);
    }
  };

  return {
    exercises,
    currentIndex,
    currentExercise: exercises[currentIndex] ?? null,
    currentBlob,
    audioQualityError,
    skipError,
    uploadError,
    qualityFailCount,
    completedCount: completedIds.length,
    // Also after a reload, or when completing failed after the last upload.
    allDone: exercises.length > 0 && exercises.every((ex) => completedIds.includes(ex.exercise_id)),
    finish,
    finishError,
    isFinishing,
    handleRecordingComplete,
    handleRecordingError,
    handleRecordingReset,
    handleNext,
    handleSkip,
    hasNextIncomplete,
    isLoading,
    isUploading,
    isSkipping,
  };
}
