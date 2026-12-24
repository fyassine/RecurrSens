import type { PatientDetail, PredictionStatus, RecordingSession } from '../types';
import { formatDateTime } from '../utils';
import { PredictionLabel } from './Badges';

interface AiResult {
  prediction: PredictionStatus;
  percentage: number | null;
  gradcamPrediction: string | null;
  gradcamPercentage: number | null;
  reasoning: string | null;
  analyzedAt: string | null;
}

const formatPercent = (value: number) =>
  `${value.toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`;

/** The analysis result of one visit. */
export function AiResultPanel({
  session,
  hasRecordings,
}: {
  session: RecordingSession;
  hasRecordings: boolean;
}) {
  // A stored result stays visible even if its recordings were moved elsewhere.
  const pending = session.prediction === 'TODO';

  return (
    <div
      role="group"
      aria-label="KI-Auswertung"
      className="border-b border-[var(--app-border)] px-3 py-2 text-[13px]"
    >
      {pending ? (
        <span className="text-[var(--app-text-secondary)]">
          KI-Auswertung: {hasRecordings ? 'Ausstehend' : 'Keine Aufnahmen für diesen Besuch'}
        </span>
      ) : (
        <ResultDetails
          label="KI-Auswertung"
          result={{
            prediction: session.prediction,
            percentage: session.ai_percentage_rp,
            gradcamPrediction: session.gradcam_prediction,
            gradcamPercentage: session.gradcam_percentage,
            reasoning: session.ai_reasoning,
            analyzedAt: session.ai_analyzed_at,
          }}
        />
      )}
    </div>
  );
}

/** Results stored on the patient before analysis was scoped to visits. */
export function LegacyAiResults({ patient }: { patient: PatientDetail }) {
  const phases = [
    {
      label: 'Prä-OP',
      result: {
        prediction: patient.prediction_pre,
        percentage: patient.ai_percentage_rp_pre,
        gradcamPrediction: patient.gradcam_prediction_pre,
        gradcamPercentage: patient.gradcam_percentage_pre,
        reasoning: patient.ai_reasoning_pre,
        analyzedAt: null,
      },
    },
    {
      label: 'Post-OP',
      result: {
        prediction: patient.prediction_post,
        percentage: patient.ai_percentage_rp_post,
        gradcamPrediction: patient.gradcam_prediction_post,
        gradcamPercentage: patient.gradcam_percentage_post,
        reasoning: patient.ai_reasoning_post,
        analyzedAt: null,
      },
    },
  ].filter((p) => p.result.prediction !== 'TODO');

  if (phases.length === 0) return null;

  return (
    <section aria-label="Frühere KI-Ergebnisse" className="section mb-4">
      <div className="section-header border-t-0">
        <h2 className="section-title m-0">Frühere KI-Ergebnisse (ohne Besuchszuordnung)</h2>
      </div>
      <div className="flex flex-col gap-2 px-3 py-2 text-[13px]">
        <p className="m-0 text-[var(--app-text-secondary)]">
          Damals aus allen Aufnahmen der jeweiligen Phase gemeinsam berechnet.
        </p>
        {phases.map((p) => (
          <ResultDetails key={p.label} label={p.label} result={p.result} />
        ))}
      </div>
    </section>
  );
}

function ResultDetails({ label, result }: { label: string; result: AiResult }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="font-semibold">{label}</span>
        <PredictionLabel value={result.prediction} />
        {result.percentage != null && (
          <span className="tabular-nums">
            Modellwahrscheinlichkeit: {formatPercent(result.percentage)}
          </span>
        )}
        {result.gradcamPrediction && (
          <span className="inline-flex items-center gap-1 tabular-nums">
            Grad-CAM:
            <PredictionLabel value={result.gradcamPrediction.toUpperCase() as PredictionStatus} />
            {result.gradcamPercentage != null && `(${formatPercent(result.gradcamPercentage)})`}
          </span>
        )}
        {result.analyzedAt && (
          <span className="text-xs tabular-nums text-[var(--app-text-secondary)]">
            Analysiert am {formatDateTime(result.analyzedAt)}
          </span>
        )}
      </div>
      {result.reasoning && (
        <p className="m-0 mt-1 whitespace-pre-line text-[var(--app-text-secondary)]">
          {result.reasoning}
        </p>
      )}
    </div>
  );
}
