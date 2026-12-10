import type { TimeSeriesQueryContext } from '@perses-dev/plugin-system';
import { LokiTimeSeriesQuery } from './lokiPlugin';

describe('Loki interval selectors', () => {
  const start = new Date('2026-01-01T12:00:07.450Z');
  const end = new Date('2026-01-01T14:00:07.450Z');
  const sampleTime = Date.parse('2026-01-01T13:00:00Z');
  const queryRange = vi.fn();
  const context: TimeSeriesQueryContext = {
    timeRange: { start, end },
    suggestedStepMs: 75000, // The Loki plugin serializes this as 1m.
    variableState: {},
    datasourceStore: {
      getDatasourceClient: vi.fn(),
      getDatasource: vi.fn(),
      listDatasourceSelectItems: vi.fn(),
      getLocalDatasources: vi.fn(),
      setLocalDatasources: vi.fn(),
      getSavedDatasources: vi.fn(),
      setSavedDatasources: vi.fn(),
    },
  };

  beforeEach(() => {
    vi.mocked(context.datasourceStore.getDatasourceClient).mockResolvedValue({ queryRange });
    queryRange.mockReset();
    queryRange.mockResolvedValue({
      data: { resultType: 'matrix', result: [{ metric: { model: 'a' }, values: [[sampleTime / 1000, '40']] }] },
    });
  });

  it.each([
    { suggestedStepMs: 15_200, step: '15s', stepMs: 15_000 },
    { suggestedStepMs: 75_000, step: '1m', stepMs: 60_000 },
    { suggestedStepMs: 4_500_000, step: '1h', stepMs: 3_600_000 },
  ])(
    'uses $step for the selector and chart grid while preserving literal filters',
    async ({ suggestedStepMs, step, stepMs }) => {
      const filter = '{model="[$__interval]"} |= `[$__interval]`';
      const query = `count_over_time(${filter}[$__interval]) + rate(${filter}[$__interval])`;
      const expected = `count_over_time(${filter}[${step}]) + rate(${filter}[${step}])`;
      const data = await LokiTimeSeriesQuery.getTimeSeriesData({ query }, { ...context, suggestedStepMs });

      expect(queryRange.mock.calls[0][0]).toMatchObject({ query: expected, step });
      expect(data.metadata?.executedQueryString).toBe(expected);
      expect(data.stepMs).toBe(stepMs);
      expect(data.timeRange?.start.toISOString()).toBe('2026-01-01T12:00:00.000Z');
      expect(data.series[0].values).toEqual([[sampleTime, 40]]);
    },
  );

  it('keeps the selected time range when Loki returns no series', async () => {
    queryRange.mockResolvedValueOnce({ data: { resultType: 'matrix', result: [] } });
    const query = 'count_over_time({job="usage"}[$__interval])';
    const data = await LokiTimeSeriesQuery.getTimeSeriesData({ query }, context);

    expect(data.series).toEqual([]);
    expect(data.timeRange).toEqual({ start, end });
    expect(data.stepMs).toBe(60_000);
  });

  it('preserves the time range and fixed selector of an ordinary query', async () => {
    const query = 'sum(count_over_time({job="usage"}[15m]))';
    const data = await LokiTimeSeriesQuery.getTimeSeriesData({ query }, context);

    expect(queryRange.mock.calls[0][0]).toMatchObject({ query });
    expect(data.timeRange).toEqual(context.timeRange);
  });
});
