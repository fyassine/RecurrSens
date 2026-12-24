import { Alert, Badge, Button, Card, Loader, Progress, Stack, Text, Title } from '@mantine/core';
import { Timer, Volume2 } from 'lucide-react';
import AudioRecorder from '../AudioRecorder';
import { useExerciseSession, getMinDuration } from '../../hooks/useExerciseSession';
import type { PatientPublic } from '../../types';

export default function RecordingScreen({
  token,
  phase,
  title,
  visitId,
  micStream,
  completedExerciseIds = [],
  onComplete,
  onConflict,
}: {
  token: string;
  phase: 'PRE_OP' | 'POST_OP';
  /** The server's name of the visit. */
  title: string;
  visitId?: string;
  micStream?: MediaStream | null;
  completedExerciseIds?: string[];
  onComplete: (patient: PatientPublic) => void;
  onConflict?: (message?: string) => void;
}) {
  const {
    exercises,
    currentIndex,
    currentExercise,
    currentBlob,
    audioQualityError,
    skipError,
    uploadError,
    qualityFailCount,
    completedCount,
    allDone,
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
  } = useExerciseSession(token, phase, onComplete, completedExerciseIds, onConflict, visitId);

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader />
      </div>
    );
  }

  if (!currentExercise) return null;

  if (allDone) {
    return (
      <Card withBorder radius="md" maw={640} mx="auto" p="lg">
        <Stack gap="md">
          <Title order={4}>{title}</Title>
          <Text>Alle Übungen sind aufgenommen. Bitte schließen Sie die Aufnahme ab.</Text>
          {finishError && <Alert color="red">{finishError}</Alert>}
          <Button size="lg" fullWidth onClick={finish} loading={isFinishing}>
            Aufnahme abschließen
          </Button>
        </Stack>
      </Card>
    );
  }

  const exampleUrl = currentExercise.example_audio_url;
  const totalExercises = exercises.length;
  const progressPct = totalExercises > 0 ? (completedCount / totalExercises) * 100 : 0;
  const showCannotDo = qualityFailCount >= 2 && !!audioQualityError;

  return (
    <Card withBorder radius="md" maw={640} mx="auto" p="lg">
      <Title order={4} mb={4}>{title}</Title>
      <Text size="xs" c="dimmed" mb={6}>
        Übung {currentIndex + 1} von {totalExercises}
      </Text>
      <Progress value={progressPct} size="sm" mb="lg" />

      <Stack gap="lg">
        <div className="rounded-lg bg-blue-50 p-4 dark:bg-blue-950/30">
          <Text fw={600} size="md" mb="xs">{currentExercise.title}</Text>
          <Text size="sm">{currentExercise.description}</Text>
          <div className="mt-3 flex flex-wrap gap-2">
            <Badge color="cyan" variant="outline" leftSection={<Timer size={12} />}>
              Mind. {getMinDuration(currentExercise.exercise_id)} Sek.
            </Badge>
            <Badge color="cyan" variant="outline" leftSection={<Volume2 size={12} />}>
              Angemessene Lautstärke
            </Badge>
          </div>
        </div>

        <AudioRecorder
          key={currentExercise.exercise_id}
          exampleAudioUrl={exampleUrl}
          micStream={micStream}
          hasQualityError={!!audioQualityError}
          minSeconds={getMinDuration(currentExercise.exercise_id)}
          onRecordingComplete={handleRecordingComplete}
          onRecordingError={handleRecordingError}
          onRecordingReset={handleRecordingReset}
        />

        {audioQualityError && (
          <Alert color="red" title="Aufnahmequalität nicht ausreichend">
            {audioQualityError}
          </Alert>
        )}
        {skipError && <Alert color="yellow">{skipError}</Alert>}
        {uploadError && <Alert color="red">{uploadError}</Alert>}
        {currentBlob && !audioQualityError && (
          <Alert color="green">Aufnahme in Ordnung</Alert>
        )}

        {showCannotDo ? (
          <Button
            variant="outline"
            color="yellow"
            size="lg"
            fullWidth
            onClick={handleSkip}
            loading={isSkipping}
          >
            Ich kann diese Übung nicht machen
          </Button>
        ) : (
          <Button
            size="lg"
            fullWidth
            disabled={!currentBlob || isSkipping || !!audioQualityError}
            loading={isUploading}
            onClick={handleNext}
          >
            {hasNextIncomplete ? 'Nächste Übung' : 'Abschließen'}
          </Button>
        )}
      </Stack>
    </Card>
  );
}
