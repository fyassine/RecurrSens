import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Alert, Loader, Text } from '@mantine/core';
import { motion, AnimatePresence } from 'motion/react';
import { getPublicPatient } from '../api/client';
import type { PatientPublic } from '../types';
import LandingScreen from '../components/wizard/LandingScreen';
import RecordingScreen from '../components/wizard/RecordingScreen';
import StartScreen from '../components/wizard/StartScreen';
import WaitingScreen from '../components/wizard/WaitingScreen';
import CompletedScreen from '../components/wizard/CompletedScreen';
import FeedbackScreen from '../components/wizard/FeedbackScreen';

type Screen = 'FEEDBACK' | 'LANDING' | 'RECORDING' | 'START' | 'TOO_EARLY' | 'SURGERY' | 'DONE';

function screenFor(patient: PatientPublic, feedbackGiven: boolean): Screen {
  const { status, visit } = patient;
  if (patient.feedback_due && !feedbackGiven) return 'FEEDBACK';
  if (status === 'NEW') return 'LANDING';
  if (status === 'CONSENT_GIVEN') return 'RECORDING';
  if (patient.waiting_for_surgery) return 'SURGERY';
  if (!visit) return 'DONE';
  if (visit.state === 'TOO_EARLY') return 'TOO_EARLY';
  return visit.started ? 'RECORDING' : 'START';
}

export default function PatientWizardPage() {
  const { token } = useParams<{ token: string }>();
  const [patient, setPatient] = useState<PatientPublic | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [justFinished, setJustFinished] = useState(false);
  // Skipping may fail to save; the form must not come back in this visit of the page.
  const [feedbackGiven, setFeedbackGiven] = useState(false);
  // Remounts the recorder after a refused request, so it starts from the server's state.
  const [revision, setRevision] = useState(0);
  // Every newer state wins over a reload that is still on its way.
  const sequence = useRef(0);

  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);

  const screen = patient ? screenFor(patient, feedbackGiven) : null;

  const apply = useCallback((data: PatientPublic) => {
    sequence.current += 1;
    setPatient(data);
  }, []);

  const reload = useCallback(async () => {
    if (!token) return false;
    const started = ++sequence.current;
    const data = await getPublicPatient(token);
    if (started === sequence.current) setPatient(data);
    return true;
  }, [token]);

  useEffect(() => {
    reload()
      .catch(() => setError('Patient nicht gefunden.'));
  }, [reload]);

  // A tab left open has to notice that the next visit has opened.
  useEffect(() => {
    if (screen === 'RECORDING') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') reload().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [screen, reload]);

  useEffect(() => {
    return () => {
      micStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handleConflict = useCallback(
    (message?: string) => {
      setNotice(message ?? '');
      reload()
        .then(() => setRevision((r) => r + 1))
        .catch(() => setNotice('Bitte laden Sie die Seite neu.'));
    },
    [reload],
  );

  const handleAdvanced = (data: PatientPublic) => {
    setNotice('');
    setJustFinished(false);
    apply(data);
  };

  const handleFinished = (data: PatientPublic) => {
    setNotice('');
    setJustFinished(true);
    apply(data);
  };

  const handleLandingStart = (stream: MediaStream, data: PatientPublic) => {
    micStreamRef.current = stream;
    setMicStream(stream);
    handleAdvanced(data);
  };

  const handleFeedbackDone = useCallback(() => {
    setFeedbackGiven(true);
    reload().catch(() => {});
  }, [reload]);

  if (!patient && !error) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Loader />
      </div>
    );
  }

  if (!token || !patient || !screen) {
    return (
      <div className="p-8 text-center">
        <Text c="red">{error || 'Unbekannter Fehler'}</Text>
      </div>
    );
  }

  const { visit } = patient;

  const renderScreen = () => {
    switch (screen) {
      case 'FEEDBACK':
        return <FeedbackScreen token={token} phase="POST_OP" onComplete={handleFeedbackDone} />;
      case 'LANDING':
        return <LandingScreen token={token} onStart={handleLandingStart} onConflict={handleConflict} />;
      case 'RECORDING':
        return (
          <RecordingScreen
            key={revision}
            token={token}
            phase={visit?.phase ?? 'PRE_OP'}
            title={visit?.label ?? 'Aufnahme'}
            visitId={visit?.id}
            micStream={micStream}
            completedExerciseIds={[
              ...patient.completed_exercise_ids,
              ...patient.skipped_exercise_ids,
            ]}
            onComplete={handleFinished}
            onConflict={handleConflict}
          />
        );
      case 'START':
        return (
          <StartScreen
            token={token}
            visit={visit!}
            justFinished={justFinished}
            onStarted={handleAdvanced}
            onConflict={handleConflict}
          />
        );
      case 'TOO_EARLY':
        return <WaitingScreen visit={visit!} justFinished={justFinished} />;
      case 'SURGERY':
        return <WaitingScreen visit={null} justFinished={justFinished} />;
      case 'DONE':
        return <CompletedScreen />;
    }
  };

  return (
    <div className="min-h-screen bg-[var(--mantine-color-body)] px-4 py-12">
      {notice && (
        <Alert color="yellow" maw={640} mx="auto" mb="md" withCloseButton onClose={() => setNotice('')}>
          {notice}
        </Alert>
      )}
      <AnimatePresence mode="wait">
        <motion.div
          key={`${screen}-${visit?.id ?? ''}`}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          transition={{ duration: 0.2 }}
        >
          {renderScreen()}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
