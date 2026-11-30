/**
 * The period of the analysis: the last hours or days, or exact dates and
 * times, with Dynatrace's own timeframe selector.
 */
import { FormField, Label } from "@dynatrace/strato-components/forms";
import { TimeframeSelector } from "@dynatrace/strato-components/filters";
import { LAST_24_HOURS, LAST_30_DAYS, LAST_7_DAYS, Timeframe, toTimeframe } from "../dql/queries";

const PRESETS: Timeframe[] = [LAST_24_HOURS, LAST_7_DAYS, { from: "now()-14d", to: "now()" }, LAST_30_DAYS];

export function PeriodPicker(props: { value: Timeframe; onChange: (value: Timeframe) => void }) {
  return (
    <div data-period style={{ minWidth: 220 }}>
      <FormField>
        <Label>Period</Label>
        <TimeframeSelector
          value={props.value}
          onChange={(v) => {
            const next = toTimeframe(v);
            if (next) props.onChange(next);
          }}
          precision="minutes"
        >
          <TimeframeSelector.Presets>
            {PRESETS.map((p) => (
              <TimeframeSelector.PresetItem key={p.from} value={p} />
            ))}
          </TimeframeSelector.Presets>
        </TimeframeSelector>
      </FormField>
    </div>
  );
}
