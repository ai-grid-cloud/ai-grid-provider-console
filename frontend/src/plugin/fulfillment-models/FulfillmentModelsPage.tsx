import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button, SearchInput, Skeleton, ToolbarItem } from '@patternfly/react-core';
import { CubesIcon } from '@patternfly/react-icons';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import { describeError } from '../../api/connect/errors';
import { PaginatedTable } from '../../components/PaginatedTable';
import { RefreshButton } from '../../components/RefreshButton';
import { RelativeTime } from '../../components/RelativeTime';
import { SimpleMenuActions } from '../../components/SimpleMenuActions';
import { TableEmptyRow } from '../../components/TableEmptyRow';
import { TableSkeletonRows } from '../../components/TableSkeletonRows';
import { EmptyListState } from '../../components/states/EmptyListState';
import { PageStateSection } from '../../components/states/PageStateSection';
import { useCatalogPages } from '../../pages/catalogPages';
import { displayNameOf } from '../../pages/models/modelView';
import { modelPath } from '../../pages/models/modelUtils';
import { EMPTY_VALUE } from '../../utilities/format';
import {
  creationTime,
  phaseLabel,
  placementClusterNames,
  useFulfillmentModels,
  useFulfillmentModelWrites,
} from './useFulfillmentModels';

const columns = ['Name', 'Model URI', 'Clusters', 'Created', 'Status', 'Actions'];

export const FulfillmentModelsPage = () => {
  const navigate = useNavigate();
  const { data: models, loaded, error, isFetching, refresh } = useFulfillmentModels();
  const { modelsPath } = useCatalogPages();
  const writes = useFulfillmentModelWrites();
  const [filter, setFilter] = useState('');
  const [busyId, setBusyId] = useState<string>();
  const [actionError, setActionError] = useState<string | null>(null);
  const rows = models.filter((model) => {
    const term = filter.trim().toLowerCase();
    if (!term) return true;
    return `${model.id} ${displayNameOf(model)} ${model.spec?.model?.uri ?? ''} ${placementClusterNames(model).join(' ')}`
      .toLowerCase()
      .includes(term);
  });

  const onDelete = async (id: string) => {
    const model = models.find((m) => m.id === id);
    if (!model || !window.confirm(`Delete model ${displayNameOf(model)}?`)) return;
    setActionError(null);
    setBusyId(id);
    try {
      await writes.deleteModel(model);
      await refresh();
    } catch (err) {
      setActionError(describeError(err).message);
    } finally {
      setBusyId(undefined);
    }
  };

  return (
    <PageStateSection
      title="Models"
      description="Models in the OSAC Fulfillment catalog."
      loaded={loaded}
      error={error}
      onRetry={() => void refresh()}
      subject="Models"
      loadingLabel="Loading models"
      showWhileLoading
      headerAction={
        <Button variant="primary" onClick={() => navigate(`${modelsPath}/deploy`)}>
          Deploy model
        </Button>
      }
    >
      {actionError && (
        <div style={{ marginBottom: '1rem' }}>
          <strong>Error:</strong> {actionError}
        </div>
      )}
      {loaded && models.length === 0 ? (
        <EmptyListState title="No models" icon={CubesIcon}>
          Deploy a model to add it to the Fulfillment catalog.
        </EmptyListState>
      ) : (
        <PaginatedTable
          rows={rows}
          isLoading={!loaded}
          toolbar={
            <>
              <ToolbarItem>
                <SearchInput
                  aria-label="Filter by model name"
                  value={filter}
                  onChange={(_event, value) => setFilter(value)}
                  onClear={() => setFilter('')}
                />
              </ToolbarItem>
              <ToolbarItem>
                <RefreshButton onRefresh={() => void refresh()} isRefreshing={isFetching} />
              </ToolbarItem>
            </>
          }
        >
          {(pageRows) => (
            <Table aria-label="Models">
              <Thead>
                <Tr>
                  {columns.map((column) => (
                    <Th key={column || 'actions'}>{column}</Th>
                  ))}
                </Tr>
              </Thead>
              <Tbody>
                {!loaded ? (
                  <TableSkeletonRows>
                    {columns.map((column) => (
                      <Td key={column || 'actions'} dataLabel={column || 'Actions'}>
                        <Skeleton fontSize="md" width="75%" />
                      </Td>
                    ))}
                  </TableSkeletonRows>
                ) : pageRows.length === 0 ? (
                  <TableEmptyRow colSpan={columns.length} body="No models match the filter." onClear={() => setFilter('')} />
                ) : (
                  pageRows.map((model) => {
                    const created = creationTime(model);
                    return (
                      <Tr key={model.id}>
                        <Td dataLabel="Name">
                          <Link to={modelPath(model, modelsPath)}>{displayNameOf(model)}</Link>
                        </Td>
                        <Td dataLabel="Model URI">{model.spec?.model?.uri || EMPTY_VALUE}</Td>
                        <Td dataLabel="Clusters">
                          {placementClusterNames(model).join(', ') || EMPTY_VALUE}
                        </Td>
                        <Td dataLabel="Created">{created ? <RelativeTime time={created} /> : EMPTY_VALUE}</Td>
                        <Td dataLabel="Status">{phaseLabel(model)}</Td>
                        <Td isActionCell>
                          <SimpleMenuActions
                            ariaLabel={`Actions for ${displayNameOf(model)}`}
                            dropdownItems={[
                              {
                                key: 'edit',
                                label: 'Edit',
                                onClick: () => navigate(`${modelPath(model, modelsPath)}/edit`),
                              },
                              { isSpacer: true },
                              {
                                key: 'delete',
                                label: 'Delete',
                                onClick: () => void onDelete(model.id),
                                isDisabled: busyId === model.id,
                                isDanger: true,
                              },
                            ]}
                          />
                        </Td>
                      </Tr>
                    );
                  })
                )}
              </Tbody>
            </Table>
          )}
        </PaginatedTable>
      )}
    </PageStateSection>
  );
};
