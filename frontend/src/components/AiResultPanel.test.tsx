import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../test/render';
import type { PatientDetail, RecordingSession } from '../types';
import { AiResultPanel, LegacyAiResults } from './AiResultPanel';

const session: RecordingSession = {
  id: 's1',
  phase: 'POST_OP',
  session_number: 1,
  visit_type: 'LEGACY',
  label: 'Post-OP 1',
  state: 'COMPLETED',
  planned_date: null,
  window_start: null,
  window_end: null,
  is_late: false,
  started_at: null,
  completed_at: null,
  skipped_at: null,
  created_at: '2026-01-01T10:00:00Z',
  visit_date: null,
  prediction: 'TODO',
  ai_percentage_rp: null,
  gradcam_prediction: '',
  gradcam_percentage: null,
  ai_reasoning: '',
  ai_analyzed_at: null,
};

const legacy = {
  prediction_pre: 'TODO',
  prediction_post: 'TODO',
} as PatientDetail;

describe('AiResultPanel', () => {
  it('shows one quiet line while pending', () => {
    renderWithProviders(<AiResultPanel session={session} hasRecordings />);
    expect(screen.getByRole('group')).toHaveTextContent(/^KI-Auswertung: Ausstehend$/);
  });

  it('says so when the visit has no recordings', () => {
    renderWithProviders(<AiResultPanel session={session} hasRecordings={false} />);
    expect(screen.getByRole('group')).toHaveTextContent('Keine Aufnahmen für diesen Besuch');
  });

  it('shows the result of the visit with German numbers', () => {
    renderWithProviders(
      <AiResultPanel
        session={{
          ...session,
          prediction: 'INFECTED',
          ai_percentage_rp: 87.5,
          gradcam_prediction: 'HEALTHY',
          gradcam_percentage: 12.25,
          ai_reasoning: 'Begründung.',
          ai_analyzed_at: '2026-01-02T10:00:00Z',
        }}
        hasRecordings
      />,
    );
    const panel = screen.getByRole('group');
    expect(panel).toHaveTextContent('RP');
    expect(panel).toHaveTextContent('Modellwahrscheinlichkeit: 87,5 %');
    expect(panel).toHaveTextContent('Keine RP(12,25 %)');
    expect(panel).toHaveTextContent('Begründung.');
    expect(panel).toHaveTextContent(/Analysiert am 02\.01\.2026/);
  });

  it('keeps showing a stored result when the recordings were moved away', () => {
    renderWithProviders(
      <AiResultPanel session={{ ...session, prediction: 'HEALTHY' }} hasRecordings={false} />,
    );
    expect(screen.getByRole('group')).toHaveTextContent('Keine RP');
  });

  it('names a failed analysis', () => {
    renderWithProviders(
      <AiResultPanel session={{ ...session, prediction: 'FAILED' }} hasRecordings />,
    );
    expect(screen.getByRole('group')).toHaveTextContent('Fehlgeschlagen');
  });
});

describe('LegacyAiResults', () => {
  it('is hidden without legacy results', () => {
    renderWithProviders(<LegacyAiResults patient={legacy} />);
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('labels legacy results as not belonging to a visit', () => {
    renderWithProviders(
      <LegacyAiResults
        patient={{ ...legacy, prediction_post: 'HEALTHY', ai_percentage_rp_post: 12.5 }}
      />,
    );
    const block = screen.getByRole('region');
    expect(block).toHaveTextContent('ohne Besuchszuordnung');
    expect(block).toHaveTextContent('Keine RP');
    expect(block).toHaveTextContent('12,5 %');
    expect(block).not.toHaveTextContent('Prä-OP');
  });
});
