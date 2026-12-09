import type { TimeSeriesQueryContext } from '@perses-dev/plugin-system';
import { LokiTimeSeriesQuery } from './lokiPlugin';

describe('Loki interval selectors', () => {
  const start = new Date('2026-01-01T12:00:07.450Z');
  const end = new Date('2026-01-01T12:15:07.450Z');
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
      data: { resultType: 'matrix', result: [{ metric: { model: 'a' }, values: [[1767269040, '40']] }] },
    });
  });

  it('matches the serialized step, preserves literal filters and plots the returned timestamp', async () => {
    const filter = '{model="[$__interval]"} |= `[$__interval]`';
    const query = `count_over_time(${filter}[$__interval]) + rate(${filter}[$__interval])`;
    const expected = `count_over_time(${filter}[1m]) + rate(${filter}[1m])`;
    const data = await LokiTimeSeriesQuery.getTimeSeriesData({ query }, context);

    expect(queryRange.mock.calls[0][0]).toMatchObject({ query: expected, step: '1m' });
    expect(data.metadata?.executedQueryString).toBe(expected);
    expect(data.stepMs).toBe(60000);
    expect(data.timeRange?.start.toISOString()).toBe('2026-01-01T12:00:00.000Z');
    expect(data.series[0].values).toEqual([[1767269040000, 40]]);
  });

  it('preserves the time range and fixed selector of an ordinary query', async () => {
    const query = 'sum(count_over_time({job="usage"}[15m]))';
    const data = await LokiTimeSeriesQuery.getTimeSeriesData({ query }, context);

    expect(queryRange.mock.calls[0][0]).toMatchObject({ query });
    expect(data.timeRange).toEqual(context.timeRange);
  });
});
