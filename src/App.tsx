import React, { useEffect, useMemo, useState, useRef } from 'react';
import * as XLSX from 'xlsx';
import { BarChart3, Calendar as CalendarIcon, Copy, Check, FileSpreadsheet, FlaskConical, X, FileCheck2, ChevronRight, Factory, Inbox, List, SlidersHorizontal, Upload, Zap, ArrowUpDown, FileDown } from 'lucide-react';
import { 
  RawOP, 
  OPStep, 
  ValidDaysConfig, 
  PRODUCTION_STEPS, 
  generateStepsForOP, 
  parseExcelDate,
  shouldIncludeProductionStep 
} from './lib/productionLogic';
import { formatToBRLDate } from './lib/utils';
import { buildProgramacaoExportRows, PROGRAMACAO_EXPORT_HEADERS } from './lib/programacaoExport';
import { appendStatusDetails } from './lib/opStatusDetails';
import type { OpStatusDetailsByOp } from './lib/opStatusDetails';
import { NucleoTriEntry, parseNucleoTriWorkbook } from './lib/nucleoTri';
import { NucleoTriSector, NucleoTriSankhyaRow, NucleoTriValidationResult, validateNucleoTri } from './lib/nucleoTriValidation';
import { CalendarModal } from './components/CalendarModal';
import { FilterBar } from './components/FilterBar';

type SankhyaProgramRow = { op: string; data: string; setor: string; qtd: number; linha: string; };
type SeriesRow = { op: string; data: string; setor: string; atividade: string; qtd: number; serieInicial: number; serieFinal: number; rawSetor: string; };
type SeriesValidationStatus = 'OK' | 'Erro';
type SeriesValidationResult = { status: SeriesValidationStatus; op: string; grupo: string; lote: string; setores: string; qtd?: number; serieInicial?: number; serieFinal?: number; datas: string; observacao: string; };
type SeriesValidationSelection = { ordem: boolean; tanque: boolean; ferragem: boolean; nucleo: boolean; };
type ValidationStatus = 'OK' | 'Programado parcial' | 'Não programado' | 'Data divergente' | 'Quantidade divergente' | 'Duplicado' | 'Extra';
type ValidationResult = { status: ValidationStatus; op: string; dataPainel?: string; dataSistema?: string; setor: string; qtdPainel?: number; qtdSistema?: number; linhaPainel?: string; linhaSistema?: string; observacao: string; };
type MainValidationInfo = { status: ValidationStatus; dataSistema?: string; observacao: string; };
type SortKey = 'op' | 'usedDate' | 'qtd_mf' | 'stepName' | 'linha' | 'status' | 'opDate';
type SortDirection = 'asc' | 'desc';
type SortConfig = { key: SortKey; direction: SortDirection } | null;
// Ordenação específica de Núcleo TRI: não afeta a ordenação da Programação principal.
type NucleoTriSortKey = 'op' | 'data' | 'quantidade' | 'modelo' | 'cliente' | 'status' | 'opDate';
type NucleoTriSortConfig = { key: NucleoTriSortKey; direction: SortDirection };
const ERROR_STATUSES: ValidationStatus[] = ['Não programado', 'Data divergente', 'Quantidade divergente', 'Duplicado', 'Extra'];
const PARTIAL_STATUS: ValidationStatus = 'Programado parcial';
type DisplayStatus = ValidationStatus | 'Sem validação';
type OpStatusImportFeedback = { kind: 'success' | 'error'; fileName: string; message: string };

const STATUS_BADGE_CLASSES: Record<DisplayStatus, string> = {
  OK: 'border-brand-accent/30 bg-brand-accent/10 text-brand-accent',
  'Programado parcial': 'border-blue-400/30 bg-blue-400/10 text-blue-300',
  'Não programado': 'border-red-400/30 bg-red-400/10 text-red-300',
  'Data divergente': 'border-amber-400/30 bg-amber-400/10 text-amber-300',
  'Quantidade divergente': 'border-amber-400/30 bg-amber-400/10 text-amber-300',
  Duplicado: 'border-purple-400/30 bg-purple-400/10 text-purple-300',
  Extra: 'border-orange-400/30 bg-orange-400/10 text-orange-300',
  'Sem validação': 'border-brand-border bg-brand-surface/70 text-brand-muted',
};

type DashboardBucket = 'conforme' | 'divergente' | 'naoProgramado' | 'semValidacao';
type DashboardGroupStats = Record<DashboardBucket, number>;

const DASHBOARD_BUCKETS: Array<{ key: DashboardBucket; label: string; color: string; description: string }> = [
  { key: 'conforme', label: 'Conforme', color: '#00EE76', description: 'Programado conforme Sankhya' },
  { key: 'divergente', label: 'Divergente', color: '#F97316', description: 'Diferença na data, quantidade ou atividade' },
  { key: 'naoProgramado', label: 'Não programado', color: '#EF4444', description: 'Não encontrado no Sankhya' },
  { key: 'semValidacao', label: 'Sem validação', color: '#6B7280', description: 'Validação ainda não executada' },
];

const createEmptyDashboardStats = (): DashboardGroupStats => ({
  conforme: 0,
  divergente: 0,
  naoProgramado: 0,
  semValidacao: 0,
});

const getDashboardBucket = (status?: ValidationStatus | 'Sem validação'): DashboardBucket => {
  if (!status || status === 'Sem validação') return 'semValidacao';
  if (status === 'OK') return 'conforme';
  if (status === 'Programado parcial') return 'divergente';
  if (status === 'Não programado') return 'naoProgramado';
  return 'divergente';
};

const buildDonutSegments = (stats: DashboardGroupStats, total: number) => {
  if (total <= 0) return [];
  let offset = 25;
  return DASHBOARD_BUCKETS
    .map(bucket => {
      const value = stats[bucket.key];
      if (!value) return null;
      const percentage = (value / total) * 100;
      const segment = {
        ...bucket,
        value,
        percentage,
        dashArray: `${percentage} ${100 - percentage}`,
        dashOffset: -offset,
      };
      offset += percentage;
      return segment;
    })
    .filter(Boolean) as Array<(typeof DASHBOARD_BUCKETS)[number] & { value: number; percentage: number; dashArray: string; dashOffset: number }>;
};


const LINKED_SECTOR_GROUPS = [
  { label: 'Ferragem + Pintura Ferragem', sectors: ['Ferragem', 'Pintura Ferragem'] },
  { label: 'Corte Núcleo + Montagem Núcleo', sectors: ['Corte Núcleo', 'Montagem Núcleo'] },
  { label: 'Estamparia + Solda Tanque + Pintura Tanque', sectors: ['Estamparia', 'Solda Tanque', 'Pintura Tanque'] },
];

const getLinkedSectorGroup = (sector: string) =>
  LINKED_SECTOR_GROUPS.find(group => group.sectors.includes(sector));

const getSectorFilterOptions = () => {
  const groupedSectors = new Set(LINKED_SECTOR_GROUPS.flatMap(group => [...group.sectors]));
  const standaloneSectors = PRODUCTION_STEPS
    .map(step => step.name)
    .filter(sector => !groupedSectors.has(sector));

  return [
    ...LINKED_SECTOR_GROUPS.map(group => group.label),
    ...standaloneSectors,
  ];
};

const getSectorsForFilter = (filterValue: string) => {
  const group = LINKED_SECTOR_GROUPS.find(item => item.label === filterValue);
  return group ? [...group.sectors] : [filterValue];
};

const getSectorGroupLabel = (sector: string) => getLinkedSectorGroup(sector)?.label || sector;
const getSectorGroupOrder = (sector: string) => {
  const groupIndex = LINKED_SECTOR_GROUPS.findIndex(group => group.sectors.includes(sector));
  if (groupIndex >= 0) return groupIndex;
  return LINKED_SECTOR_GROUPS.length + PRODUCTION_STEPS.findIndex(step => step.name === sector);
};
const getSectorOrderInsideGroup = (sector: string) => {
  const group = getLinkedSectorGroup(sector);
  if (!group) return 0;
  return group.sectors.indexOf(sector);
};
const getGroupedStepKey = (step: OPStep) => `${step.op}|${Math.round(Number(step.qtd_mf || 0) * 1000) / 1000}|${getSectorGroupLabel(step.stepName)}`;



const SECTOR_SANKHYA_CODES: Record<string, string[]> = {
  'Bobinagem AT': ['2658', '2480', '2026'],
  'Bobinagem BT': ['2640', '2487', '2033'],
  'Corte Núcleo': ['2714', '2471'],
  'Estamparia': ['2881', '2829'],
  'Ferragem': ['2818'],
  'Isolante': ['2694'],
  'Montagem Final': ['2701', '2436', '2198', '2187'],
  'Montagem Núcleo': ['2716', '2473'],
  'MPA': ['2855', '2460', '2907', '2896'],
  'Pintura Ferragem': ['2819', '2512'],
  'Pintura Tanque': ['2885', '2833'],
  'Solda Tanque': ['2883', '2831'],
};

const getSectorSankhyaCodes = (sector: string) => SECTOR_SANKHYA_CODES[sector] || [];

const COD_TO_SETOR: Record<string, string> = {
  '2658':'BOBINAGEM AT','2480':'BOBINAGEM AT','2026':'BOBINAGEM AT',
  '2640':'BOBINAGEM BT','2487':'BOBINAGEM BT','2033':'BOBINAGEM BT',
  '2714':'CORTE NUCLEO','2471':'CORTE NUCLEO',
  '2881':'ESTAMPARIA','2829':'ESTAMPARIA',
  '2818':'FERRAGEM',
  '2694':'ISOLANTE',
  '2701':'Montagem Final','2436':'Montagem Final','2198':'Montagem Final','2187':'Montagem Final',
  '2716':'MONTAGEM NUCLEO','2473':'MONTAGEM NUCLEO',
  '2855':'MPA','2460':'MPA','2907':'MPA','2896':'MPA',
  '2819':'Pintura Ferragem','2512':'Pintura Ferragem',
  '2885':'Pintura Tanque','2833':'Pintura Tanque',
  '2883':'Solda Tanque','2831':'Solda Tanque'
};

const normalizeSankhyaCod = (cod: any) =>
  String(cod ?? '')
    .trim()
    .replace(/\.0+$/, '')
    .replace(/[^0-9]/g, '');

const mapCodToSetor = (cod: any, fallback: string) => {
  const key = normalizeSankhyaCod(cod);
  return COD_TO_SETOR[key] || fallback;
};

const STORAGE_KEYS = {
  validDaysConfig: 'itam_prog_valid_days_config_v1',
  rawOPs: 'itam_prog_raw_ops_v1',
  calculatedSteps: 'itam_prog_calculated_steps_v1',
  sankhyaRows: 'itam_prog_sankhya_rows_v1',
  validationResults: 'itam_prog_validation_results_v1',
  showOnlyErrors: 'itam_prog_show_only_errors_v1',
  showOnlyPartial: 'itam_prog_show_only_partial_v1',
  optionalStepsConfig: 'itam_prog_optional_steps_config_v1',
  nucleoTriEntries: 'itam_prog_nucleo_tri_entries_v1',
  nucleoTriSource: 'itam_prog_nucleo_tri_source_v1',
  nucleoTriSankhyaRows: 'itam_prog_nucleo_tri_sankhya_rows_v1',
  nucleoTriSector: 'itam_prog_nucleo_tri_sankhya_sector_v1',
  opStatuses: 'itam_prog_op_statuses_v1',
  opStatusDetails: 'itam_prog_op_status_details_v1',
};

const readStorage = <T,>(key: string, fallback: T): T => {
  if (typeof window === 'undefined') return fallback;

  try {
    const stored = window.localStorage.getItem(key);
    return stored ? (JSON.parse(stored) as T) : fallback;
  } catch (error) {
    console.warn(`Não foi possível carregar ${key} do localStorage.`, error);
    return fallback;
  }
};

const writeStorage = (key: string, value: unknown) => {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn(`Não foi possível salvar ${key} no localStorage.`, error);
  }
};

const DEFAULT_VALID_DAYS_CONFIG: ValidDaysConfig = {
  invalidDays: [],
  extraValidDays: []
};

type OptionalStepsConfig = {
  pinturaFerragem: boolean;
  montagemNucleo: boolean;
};

const DEFAULT_OPTIONAL_STEPS_CONFIG: OptionalStepsConfig = {
  pinturaFerragem: true,
  montagemNucleo: true,
};

const applyOptionalStepsConfig = (steps: OPStep[], config: OptionalStepsConfig) =>
  steps.filter(step => {
    if (step.stepName === 'Pintura Ferragem' && !config.pinturaFerragem) return false;
    if (step.stepName === 'Montagem Núcleo' && !config.montagemNucleo) return false;
    return true;
  });

const consolidateDirectSteps = (steps: OPStep[]): OPStep[] => {
  const grouped = new Map<string, OPStep>();
  const result: OPStep[] = [];
  for (const step of steps) {
    if (!step.id.startsWith('direta:')) {
      result.push(step);
      continue;
    }
    const key = JSON.stringify([step.op, step.usedDate, step.stepName, step.linha.trim().toUpperCase()]);
    const previous = grouped.get(key);
    if (previous) {
      previous.qtd_mf += step.qtd_mf;
    } else {
      const copy = { ...step };
      grouped.set(key, copy);
      result.push(copy);
    }
  }
  return result;
};

export default function App() {
  const [validDaysConfig, setValidDaysConfig] = useState<ValidDaysConfig>(() =>
    readStorage(STORAGE_KEYS.validDaysConfig, DEFAULT_VALID_DAYS_CONFIG)
  );
  
  const [optionalStepsConfig, setOptionalStepsConfig] = useState<OptionalStepsConfig>(() =>
    readStorage(STORAGE_KEYS.optionalStepsConfig, DEFAULT_OPTIONAL_STEPS_CONFIG)
  );
  const [isOptionalStepsOpen, setIsOptionalStepsOpen] = useState(false);
  const [optionalStepsDraft, setOptionalStepsDraft] = useState<OptionalStepsConfig>(() =>
    readStorage(STORAGE_KEYS.optionalStepsConfig, DEFAULT_OPTIONAL_STEPS_CONFIG)
  );

  const [opStatuses, setOpStatuses] = useState<Record<string, string>>(() => readStorage(STORAGE_KEYS.opStatuses, {}));
  const [opStatusDetails, setOpStatusDetails] = useState<OpStatusDetailsByOp>(() =>
    readStorage(STORAGE_KEYS.opStatusDetails, {})
  );
  const [opStatusImportFeedback, setOpStatusImportFeedback] = useState<OpStatusImportFeedback | null>(null);
  const [rawOPs, setRawOPs] = useState<RawOP[]>(() => readStorage(STORAGE_KEYS.rawOPs, []));
  const [calculatedSteps, setCalculatedSteps] = useState<OPStep[]>(() => {
    const saved = readStorage<OPStep[]>(STORAGE_KEYS.calculatedSteps, []);
    return saved.some(step => step.id.startsWith('direta:'))
      ? consolidateDirectSteps(saved)
      : applyOptionalStepsConfig(saved.filter(step => shouldIncludeProductionStep(step.linha, step.stepName)), optionalStepsConfig);
  });
  const isDirectProgramming = calculatedSteps.some(step => step.id.startsWith('direta:'));
  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isTestModalOpen, setIsTestModalOpen] = useState(false);
  const [testMfDate, setTestMfDate] = useState('');
  const [testSteps, setTestSteps] = useState<OPStep[]>([]);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'programacao' | 'dashboard' | 'validarSerie' | 'nucleoTri' | 'incorreto'>('programacao');
  const [nucleoTriEntries, setNucleoTriEntries] = useState<NucleoTriEntry[]>(() => readStorage(STORAGE_KEYS.nucleoTriEntries, []));
  const [nucleoTriSource, setNucleoTriSource] = useState<string>(() => readStorage(STORAGE_KEYS.nucleoTriSource, ''));
  const [nucleoTriIgnored, setNucleoTriIgnored] = useState(0);
  const [nucleoTriOpFilter, setNucleoTriOpFilter] = useState('');
  const [nucleoTriDateStart, setNucleoTriDateStart] = useState('');
  const [nucleoTriDateEnd, setNucleoTriDateEnd] = useState('');
  const [nucleoTriOnlyMultipleDates, setNucleoTriOnlyMultipleDates] = useState(false);
  const [nucleoTriSortConfig, setNucleoTriSortConfig] = useState<NucleoTriSortConfig>({ key: 'data', direction: 'asc' });
  const [nucleoTriSankhyaRows, setNucleoTriSankhyaRows] = useState<NucleoTriSankhyaRow[]>(() => readStorage(STORAGE_KEYS.nucleoTriSankhyaRows, []));
  const [nucleoTriSector, setNucleoTriSector] = useState<NucleoTriSector>(() => readStorage(STORAGE_KEYS.nucleoTriSector, 'Corte Núcleo'));
  const [isNucleoTriValidationOpen, setIsNucleoTriValidationOpen] = useState(false);
  const [nucleoTriOnlyErrors, setNucleoTriOnlyErrors] = useState(false);
  const [nucleoTriOnlyPartial, setNucleoTriOnlyPartial] = useState(false);
  const [isMobileFiltersOpen, setIsMobileFiltersOpen] = useState(false);
  // Somente a última linha copiada fica destacada.
  // Ao copiar outra OP ou Data, a linha anterior desmarca automaticamente.
  const [copiedRowKey, setCopiedRowKey] = useState<string | null>(null);

  const [errorInfo, setErrorInfo] = useState<string | null>(null);
  const [isValidationModalOpen, setIsValidationModalOpen] = useState(false);
  const [sankhyaRows, setSankhyaRows] = useState<SankhyaProgramRow[]>(() => readStorage(STORAGE_KEYS.sankhyaRows, []));
  const [validationResults, setValidationResults] = useState<ValidationResult[]>(() => readStorage(STORAGE_KEYS.validationResults, []));
  const [showOnlyErrors, setShowOnlyErrors] = useState<boolean>(() => readStorage(STORAGE_KEYS.showOnlyErrors, false));
  const [showOnlyPartial, setShowOnlyPartial] = useState<boolean>(() => readStorage(STORAGE_KEYS.showOnlyPartial, false));
  const [seriesRows, setSeriesRows] = useState<SeriesRow[]>([]);
  const [seriesValidationResults, setSeriesValidationResults] = useState<SeriesValidationResult[]>([]);
  const [showOnlySeriesErrors, setShowOnlySeriesErrors] = useState(false);
  const [seriesValidationSelection, setSeriesValidationSelection] = useState<SeriesValidationSelection>({ ordem: true, tanque: true, ferragem: true, nucleo: true });

  const fileInputRef = useRef<HTMLInputElement>(null);
  const directFileInputRef = useRef<HTMLInputElement>(null);
  const [directImportFeedback, setDirectImportFeedback] = useState('');
  const opStatusFileInputRef = useRef<HTMLInputElement>(null);
  const validationFileInputRef = useRef<HTMLInputElement>(null);
  const seriesFileInputRef = useRef<HTMLInputElement>(null);
  const nucleoTriFileInputRef = useRef<HTMLInputElement>(null);
  const nucleoTriValidationFileInputRef = useRef<HTMLInputElement>(null);

  const [filters, setFilters] = useState({
    dateStart: '',
    dateEnd: '',
    sector: '',
    linha: '',
    op: '',
    opStatus: ''
  });
  const [sortConfig, setSortConfig] = useState<SortConfig>(null);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.validDaysConfig, validDaysConfig);
  }, [validDaysConfig]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.optionalStepsConfig, optionalStepsConfig);
  }, [optionalStepsConfig]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.nucleoTriEntries, nucleoTriEntries);
  }, [nucleoTriEntries]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.nucleoTriSource, nucleoTriSource);
  }, [nucleoTriSource]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.nucleoTriSankhyaRows, nucleoTriSankhyaRows);
  }, [nucleoTriSankhyaRows]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.nucleoTriSector, nucleoTriSector);
  }, [nucleoTriSector]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.opStatuses, opStatuses);
  }, [opStatuses]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.rawOPs, rawOPs);
  }, [rawOPs]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.calculatedSteps, calculatedSteps);
  }, [calculatedSteps]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.sankhyaRows, sankhyaRows);
  }, [sankhyaRows]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.validationResults, validationResults);
  }, [validationResults]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.showOnlyErrors, showOnlyErrors);
  }, [showOnlyErrors]);

  useEffect(() => {
    writeStorage(STORAGE_KEYS.showOnlyPartial, showOnlyPartial);
  }, [showOnlyPartial]);


  const normalizeHeader = (value: string) =>
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

  const getCellValue = (row: Record<string, any>, aliases: string[]) => {
    const normalizedAliases = aliases.map(normalizeHeader);
    const foundKey = Object.keys(row).find(key => normalizedAliases.includes(normalizeHeader(key)));
    return foundKey ? row[foundKey] : undefined;
  };

  const getCellFromRowArray = (headers: any[], row: any[], aliases: string[]) => {
    // Prioriza a ordem dos aliases. Isso evita pegar "Atividade" (código)
    // antes de "Descrição (Atividade)" (setor correto) quando as duas colunas existem.
    for (const alias of aliases) {
      const normalizedAlias = normalizeHeader(alias);
      const foundIndex = headers.findIndex(header => normalizeHeader(String(header ?? '')) === normalizedAlias);
      if (foundIndex >= 0) return row[foundIndex];
    }
    return undefined;
  };

  const rowHasAnyAlias = (headers: any[], aliases: string[]) => {
    const normalizedAliases = aliases.map(normalizeHeader);
    return headers.some(header => normalizedAliases.includes(normalizeHeader(String(header ?? ''))));
  };

  const findHeaderRowIndex = (rows: any[][], requiredAliasGroups: string[][]) => {
    return rows.findIndex(row => requiredAliasGroups.every(group => rowHasAnyAlias(row, group)));
  };

  const parseNumber = (value: any) => {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') return value;
    const parsed = Number(String(value).replace(',', '.').trim());
    return Number.isFinite(parsed) ? parsed : 0;
  };

  const normalizeText = (value: any) =>
    String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

  const normalizeSectorName = (value: any) => {
    const normalized = normalizeText(value);
    const direct = PRODUCTION_STEPS.find(step => normalizeText(step.name) === normalized);
    if (direct) return direct.name;

    const sectorAliases: Record<string, string> = {
      MONTAGEMFINAL: 'Montagem Final',
      MONTFINAL: 'Montagem Final',
      MONTAGEMFINALTAMPA: 'Montagem Final',
      MF: 'Montagem Final',
      PINTURATANQUE: 'Pintura Tanque',
      PINTURATANQUETAMPA: 'Pintura Tanque',
      PINTURATANQUEETAMPA: 'Pintura Tanque',
      PINTTANQUE: 'Pintura Tanque',
      MPA: 'MPA',
      SOLDATANQUE: 'Solda Tanque',
      SOLDATANQUETAMPA: 'Solda Tanque',
      SOLDATANQUEETAMPA: 'Solda Tanque',
      SOLDTANQUE: 'Solda Tanque',
      BOBINAGEMAT: 'Bobinagem AT',
      BOBINAGEMALTA: 'Bobinagem AT',
      MONTAGEMNUCLEO: 'Montagem Núcleo',
      MONTAGEMDONUCLEO: 'Montagem Núcleo',
      MONTNUCLEO: 'Montagem Núcleo',
      ESTAMPARIA: 'Estamparia',
      ESTAMPTANQUETAMPA: 'Estamparia',
      ESTAMPARIATANQUETAMPA: 'Estamparia',
      ESTAMPARIATANQUE: 'Estamparia',
      PINTURAFERRAGEM: 'Pintura Ferragem',
      PINTFERRAGEM: 'Pintura Ferragem',
      BOBINAGEMBT: 'Bobinagem BT',
      BOBINAGEMBAIXA: 'Bobinagem BT',
      CORTENUCLEO: 'Corte Núcleo',
      CORTEDONUCLEO: 'Corte Núcleo',
      FERRAGEM: 'Ferragem',
      ISOLANTE: 'Isolante'
    };

    return sectorAliases[normalized] || String(value ?? '').trim();
  };

  const normalizeOp = (value: any) => {
    // A OP pode vir do Sankhya como texto. Esta limpeza remove espaços comuns,
    // espaços invisíveis, quebras de linha, tabs e mantém somente os dígitos.
    return String(value ?? '')
      .trim()
      .replace(/\u00A0/g, '')
      .replace(/\s+/g, '')
      .replace(/\.0+$/, '')
      .replace(/[^0-9]/g, '');
  };

  const normalizeQty = (value: any) => Math.round(parseNumber(value) * 1000) / 1000;

  const getValidationKey = (op: string, data: string, setor: string) =>
    `${normalizeOp(op)}|${data}|${normalizeText(normalizeSectorName(setor))}`;


  const buildValidationResults = (systemRows: SankhyaProgramRow[], stepsForValidation: OPStep[] = calculatedSteps) => {
    if (stepsForValidation.length === 0) {
      setErrorInfo('Gere a programação do painel antes de validar com o relatório do Sankhya.');
      setTimeout(() => setErrorInfo(null), 3500);
      setValidationResults([]);
      return;
    }

    const direct = stepsForValidation.some(step => step.id.startsWith('direta:'));
    const panelMap = new Map<string, OPStep>();
    const directCounts = new Map<string, number>();
    stepsForValidation.forEach(step => {
      const key = getValidationKey(step.op, step.usedDate, step.stepName);
      const previous = panelMap.get(key);
      panelMap.set(key, direct && previous ? { ...previous, qtd_mf: previous.qtd_mf + step.qtd_mf } : step);
      directCounts.set(key, (directCounts.get(key) || 0) + 1);
    });
    // O relatório Sankhya é conferido integralmente, inclusive atividades ausentes da base.

    const systemMap = new Map<string, SankhyaProgramRow[]>();
    const systemByOpSector = new Map<string, SankhyaProgramRow[]>();
    const systemByOpSectorQty = new Map<string, SankhyaProgramRow[]>();
    const systemByOp = new Map<string, SankhyaProgramRow[]>();
    const systemByOpDate = new Map<string, SankhyaProgramRow[]>();

    systemRows.forEach(row => {
      const normalizedOp = normalizeOp(row.op);
      const normalizedSector = normalizeText(normalizeSectorName(row.setor));

      const exactKey = getValidationKey(row.op, row.data, row.setor);
      const exactList = systemMap.get(exactKey) || [];
      exactList.push(row);
      systemMap.set(exactKey, exactList);

      const opSectorKey = `${normalizedOp}|${normalizedSector}`;
      const sectorList = systemByOpSector.get(opSectorKey) || [];
      sectorList.push(row);
      systemByOpSector.set(opSectorKey, sectorList);

      const opSectorQtyKey = `${opSectorKey}|${normalizeQty(row.qtd)}`;
      const sectorQtyList = systemByOpSectorQty.get(opSectorQtyKey) || [];
      sectorQtyList.push(row);
      systemByOpSectorQty.set(opSectorQtyKey, sectorQtyList);

      const opList = systemByOp.get(normalizedOp) || [];
      opList.push(row);
      systemByOp.set(normalizedOp, opList);

      const opDateKey = `${normalizedOp}|${row.data}`;
      const opDateList = systemByOpDate.get(opDateKey) || [];
      opDateList.push(row);
      systemByOpDate.set(opDateKey, opDateList);
    });

    const buildNotProgrammedObservation = (panelStep: OPStep) => {
      const normalizedOp = normalizeOp(panelStep.op);
      const opDateKey = `${normalizedOp}|${panelStep.usedDate}`;
      const sameOpDateMatches = systemByOpDate.get(opDateKey) || [];
      const sameOpMatches = systemByOp.get(normalizedOp) || [];

      if (sameOpDateMatches.length > 0) {
        const setores = Array.from(new Set(sameOpDateMatches.map(row => normalizeSectorName(row.setor)))).join(', ');
        return `A OP existe no Sankhya nesta data, mas em outro setor. Setores encontrados: ${setores}. Painel: ${panelStep.stepName}.`;
      }

      if (sameOpMatches.length > 0) {
        const amostra = sameOpMatches
          .slice(0, 5)
          .map(row => `${formatToBRLDate(row.data)} / ${normalizeSectorName(row.setor)} / qtd ${row.qtd}`)
          .join(' | ');
        return `A OP existe no Sankhya, mas não com a mesma combinação de data e setor. Painel: ${formatToBRLDate(panelStep.usedDate)} / ${panelStep.stepName} / qtd ${panelStep.qtd_mf}. Sankhya: ${amostra}${sameOpMatches.length > 5 ? '...' : ''}`;
      }

      return `OP não encontrada no relatório do Sankhya após normalização. OP painel normalizada: ${normalizedOp}.`;
    };

    const results: ValidationResult[] = [];

    (direct ? Array.from(panelMap.values()) : stepsForValidation).forEach(panelStep => {
      const exactKey = getValidationKey(panelStep.op, panelStep.usedDate, panelStep.stepName);
      const exactMatches = systemMap.get(exactKey) || [];
      const qtdPainel = normalizeQty(panelStep.qtd_mf);
      const opSectorKey = `${normalizeOp(panelStep.op)}|${normalizeText(normalizeSectorName(panelStep.stepName))}`;
      const opSectorQtyKey = `${opSectorKey}|${qtdPainel}`;
      const sameOpSectorQtyMatches = systemByOpSectorQty.get(opSectorQtyKey) || [];

      const exactQtyMatches = exactMatches.filter(match => normalizeQty(match.qtd) === qtdPainel);

      if (direct && exactMatches.length > 0 && ((directCounts.get(exactKey) || 0) > 1 || (exactMatches.length > 1 && exactQtyMatches.length < 2))) {
        const total = normalizeQty(exactMatches.reduce((sum, row) => sum + row.qtd, 0));
        const match = exactMatches[0];
        results.push({ status: total === qtdPainel ? 'OK' : 'Quantidade divergente', op: panelStep.op, dataPainel: panelStep.usedDate, dataSistema: match.data, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, qtdSistema: total, linhaPainel: panelStep.linha, linhaSistema: match.linha, observacao: 'Conferência da soma dos registros da mesma OP, data e setor. Painel: ' + qtdPainel + '; Sankhya: ' + total + '.' });
      } else if (exactQtyMatches.length === 1) {
        const match = exactQtyMatches[0];
        results.push({ status: 'OK', op: panelStep.op, dataPainel: panelStep.usedDate, dataSistema: match.data, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, qtdSistema: match.qtd, linhaPainel: panelStep.linha, linhaSistema: match.linha, observacao: 'Programação encontrada corretamente no Sankhya, incluindo data e quantidade.' });
      } else if (exactQtyMatches.length > 1) {
        const first = exactQtyMatches[0];
        results.push({ status: 'Duplicado', op: panelStep.op, dataPainel: panelStep.usedDate, dataSistema: first.data, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, qtdSistema: first.qtd, linhaPainel: panelStep.linha, linhaSistema: first.linha, observacao: 'A mesma combinação OP + Data + Setor + Quantidade aparece ' + exactQtyMatches.length + 'x no relatório do Sankhya.' });
      } else if (exactMatches.length > 0) {
        const first = exactMatches[0];
        results.push({ status: 'Quantidade divergente', op: panelStep.op, dataPainel: panelStep.usedDate, dataSistema: first.data, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, qtdSistema: first.qtd, linhaPainel: panelStep.linha, linhaSistema: first.linha, observacao: 'OP, data e setor conferem, mas a quantidade está diferente no Sankhya.' });
      } else if (sameOpSectorQtyMatches.length > 0) {
        const first = sameOpSectorQtyMatches[0];
        results.push({ status: 'Data divergente', op: panelStep.op, dataPainel: panelStep.usedDate, dataSistema: first.data, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, qtdSistema: first.qtd, linhaPainel: panelStep.linha, linhaSistema: first.linha, observacao: 'OP, setor e quantidade conferem, mas a data programada é diferente no Sankhya.' });
      } else {
        results.push({ status: 'Não programado', op: panelStep.op, dataPainel: panelStep.usedDate, setor: panelStep.stepName, qtdPainel: panelStep.qtd_mf, linhaPainel: panelStep.linha, observacao: buildNotProgrammedObservation(panelStep) });
      }
    });

    // A base é a referência: combinações extras e saldos excedentes são indevidos.
    systemMap.forEach((rows, key) => {
      const planned = direct ? panelMap.get(key)?.qtd_mf ?? 0 : stepsForValidation.filter(step => getValidationKey(step.op, step.usedDate, step.stepName) === key).reduce((sum, step) => sum + step.qtd_mf, 0);
      const total = normalizeQty(rows.reduce((sum, row) => sum + row.qtd, 0));
      const exists = panelMap.has(key);
      const excess = normalizeQty(total - planned);
      if (exists && excess <= 0) return;
      const first = rows[0];
      results.push({ status: 'Extra', op: first.op, dataSistema: first.data, setor: first.setor, qtdPainel: planned, qtdSistema: total, linhaSistema: Array.from(new Set(rows.map(row => row.linha).filter(Boolean))).join(' / '), observacao: exists ? 'Quantidade excedente no Sankhya: ' + excess + ' peça(s). Base: ' + planned + '; Sankhya: ' + total + '.' : 'Programação indevida: OP, data e setor não existem na base. ' + rows.length + ' registro(s) no Sankhya.' });
    });

    const applyPartialStatusByOpSector = (items: ValidationResult[]) => {
      const grouped = new Map<string, ValidationResult[]>();

      items.forEach(item => {
        if (!item.dataPainel) return;
        const key = `${normalizeOp(item.op)}|${normalizeText(normalizeSectorName(item.setor))}`;
        const list = grouped.get(key) || [];
        list.push(item);
        grouped.set(key, list);
      });

      grouped.forEach(groupItems => {
        const okItems = groupItems.filter(item => item.status === 'OK');
        const missingItems = groupItems.filter(item => item.status === 'Não programado');
        if (okItems.length === 0 || missingItems.length === 0) return;

        const qtdOk = okItems.reduce((sum, item) => sum + normalizeQty(item.qtdPainel || 0), 0);
        const qtdFaltante = missingItems.reduce((sum, item) => sum + normalizeQty(item.qtdPainel || 0), 0);
        const faltas = missingItems
          .slice()
          .sort((a, b) => (a.dataPainel || '').localeCompare(b.dataPainel || ''))
          .map(item => `${formatToBRLDate(item.dataPainel || '')} - ${normalizeQty(item.qtdPainel || 0)} peça(s)`)
          .join(' | ');

        okItems.forEach(item => {
          item.status = PARTIAL_STATUS;
          item.observacao = `Parte deste OP + setor foi encontrada corretamente no Sankhya, mas ainda existe saldo não programado no mesmo setor. Programado: ${qtdOk} peça(s). Faltante: ${qtdFaltante} peça(s). Falta programar: ${faltas}.`;
        });
      });
    };

    const applyPartialStatusByLinkedSectorGroup = (items: ValidationResult[]) => {
      const grouped = new Map<string, ValidationResult[]>();

      items.forEach(item => {
        if (!item.dataPainel) return;
        const linkedGroup = getLinkedSectorGroup(normalizeSectorName(item.setor));
        if (!linkedGroup) return;

        // Complementa a regra antiga sem substituí-la:
        // antes a parcialidade era analisada por OP + setor; agora, quando o setor
        // pertence a um grupo produtivo, também avaliamos OP + grupo + quantidade.
        const key = [
          normalizeOp(item.op),
          normalizeText(linkedGroup.label),
          normalizeQty(item.qtdPainel || 0),
        ].join('|');

        const list = grouped.get(key) || [];
        list.push(item);
        grouped.set(key, list);
      });

      grouped.forEach(groupItems => {
        const okItems = groupItems.filter(item => item.status === 'OK');
        if (okItems.length === 0) return;

        const missingItems = groupItems.filter(item => item.status === 'Não programado');
        if (missingItems.length === 0) return;

        const linkedGroup = getLinkedSectorGroup(normalizeSectorName(groupItems[0].setor));
        if (!linkedGroup) return;

        const sectorsWithOk = Array.from(new Set(okItems.map(item => normalizeSectorName(item.setor))));
        const sectorsMissing = Array.from(new Set(missingItems.map(item => normalizeSectorName(item.setor))));
        const qtdOk = okItems.reduce((sum, item) => sum + normalizeQty(item.qtdPainel || 0), 0);
        const qtdFaltante = missingItems.reduce((sum, item) => sum + normalizeQty(item.qtdPainel || 0), 0);
        const faltas = missingItems
          .slice()
          .sort((a, b) => {
            const sectorDiff = getSectorOrderInsideGroup(a.setor) - getSectorOrderInsideGroup(b.setor);
            if (sectorDiff !== 0) return sectorDiff;
            return (a.dataPainel || '').localeCompare(b.dataPainel || '');
          })
          .map(item => `${normalizeSectorName(item.setor)} em ${formatToBRLDate(item.dataPainel || '')} - ${normalizeQty(item.qtdPainel || 0)} peça(s)`)
          .join(' | ');

        okItems.forEach(item => {
          item.status = PARTIAL_STATUS;
          item.observacao = `Este setor foi encontrado corretamente pela regra individual, mas o grupo produtivo ainda está incompleto. Grupo: ${linkedGroup.label}. Setores OK: ${sectorsWithOk.join(', ')}. Setores faltantes: ${sectorsMissing.join(', ')}. Programado no grupo: ${qtdOk} peça(s). Faltante no grupo: ${qtdFaltante} peça(s). Falta programar: ${faltas}.`;
        });
      });
    };

    applyPartialStatusByOpSector(results);
    applyPartialStatusByLinkedSectorGroup(results);

    results.sort((a, b) => {
      const statusOrder: Record<ValidationStatus, number> = { 'Não programado': 0, 'Programado parcial': 1, 'Data divergente': 2, 'Quantidade divergente': 3, Duplicado: 4, Extra: 5, OK: 6 };
      if (statusOrder[a.status] !== statusOrder[b.status]) return statusOrder[a.status] - statusOrder[b.status];
      if (a.op !== b.op) return a.op.localeCompare(b.op, undefined, { numeric: true });
      return (a.dataPainel || a.dataSistema || '').localeCompare(b.dataPainel || b.dataSistema || '');
    });

    setValidationResults(results);
  };

  // Atualiza a conferência salva ao abrir uma programação pronta já existente.
  // Não altera o relatório Sankhya nem as regras da importação tradicional.
  useEffect(() => {
    if (isDirectProgramming && sankhyaRows.length > 0) {
      buildValidationResults(sankhyaRows, calculatedSteps);
    }
  }, []);

  const handleValidationFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorInfo(null);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const buffer = evt.target?.result;
        const wb = XLSX.read(buffer, { type: 'array', cellDates: true, dateNF: 'dd/MM/yyyy' });
        const ws = wb.Sheets[wb.SheetNames[0]];

        const opAliases = ['OP-Pai', 'OP Pai', 'OPPAI', 'OP Pai ', 'OP', 'Nro OP', 'NRO OP', 'Nro. OP'];
        const dateAliases = ['Dt.Programada', 'Dt Programada', 'Data Programada', 'DATA PROGRAMADA', 'DT PROGRAMADA', 'Dia', 'Data'];
        const sectorAliases = ['Descr.Atividade', 'Descr Atividade', 'Descricao Atividade', 'Descrição Atividade', 'Descrição (Atividade)', 'Descr. Atividade', 'Desc Atividade', 'Setor'];
        const codAliases = ['Atividade', 'Cod.Atividade', 'Cod Atividade', 'COD ATIVIDADE', 'Codigo Atividade', 'Cód. Atividade', 'Cód Atividade', 'Cod Sankhya', 'COD SANKHYA', 'Código Sankhya'];
        const sectorOrCodAliases = [...sectorAliases, ...codAliases];
        const qtdAliases = ['Qtd.Programada', 'Qtd Programada', 'Quantidade Programada', 'QTD PROGRAMADA', 'Qtd', 'Quantidade'];
        const linhaAliases = ['Linha Prod', 'Linha Produção', 'Linha Producao', 'Linha'];

        // O relatório do Sankhya geralmente vem com cabeçalho, emissão e total
        // nas primeiras linhas. Por isso não podemos assumir que a linha 1 é o cabeçalho.
        const rows = XLSX.utils.sheet_to_json<any[]>(ws, {
          header: 1,
          defval: '',
          raw: false,
          dateNF: 'dd/MM/yyyy'
        });

        const headerRowIndex = findHeaderRowIndex(rows, [opAliases, dateAliases, sectorOrCodAliases]);
        if (headerRowIndex < 0) {
          setErrorInfo('Não encontrei o cabeçalho do Sankhya. O relatório precisa ter OP-Pai, Dt.Programada e Atividade/Cód. Atividade ou Descr.Atividade.');
          setSankhyaRows([]);
          setValidationResults([]);
          return;
        }

        const headers = rows[headerRowIndex];
        const parsedRows: SankhyaProgramRow[] = rows.slice(headerRowIndex + 1)
          .map(row => {
            const opValue = getCellFromRowArray(headers, row, opAliases);
            const dateValue = getCellFromRowArray(headers, row, dateAliases);
            const sectorValue = getCellFromRowArray(headers, row, sectorAliases);
            const codValue = getCellFromRowArray(headers, row, codAliases);

            return {
              op: normalizeOp(opValue),
              data: parseExcelDate(dateValue) || '',
              setor: normalizeSectorName(mapCodToSetor(codValue, sectorValue)),
              qtd: parseNumber(getCellFromRowArray(headers, row, qtdAliases)),
              linha: String(getCellFromRowArray(headers, row, linhaAliases) ?? '').trim().toUpperCase()
            };
          })
          .filter(row => row.op && row.data && row.setor);

        if (parsedRows.length === 0) {
          setErrorInfo('Encontrei o cabeçalho do Sankhya, mas nenhuma linha válida com OP, data programada e setor. Verifique se o relatório tem dados abaixo do cabeçalho.');
          setSankhyaRows([]);
          setValidationResults([]);
          return;
        }

        setSankhyaRows(parsedRows);
        buildValidationResults(parsedRows);
      } catch (error) {
        console.error(error);
        setErrorInfo('Não foi possível ler o relatório do Sankhya. Envie um arquivo .xls ou .xlsx válido.');
      }
    };
    reader.onerror = () => setErrorInfo('Erro ao carregar o relatório do Sankhya. Tente novamente.');
    reader.readAsArrayBuffer(file);
    if (validationFileInputRef.current) validationFileInputRef.current.value = '';
  };



  const SERIES_GROUPS = [
    { label: 'Tanque', sectors: ['Estamparia', 'Solda Tanque', 'Pintura Tanque'] },
    { label: 'Ferragem', sectors: ['Ferragem', 'Pintura Ferragem'] },
    { label: 'Núcleo', sectors: ['Corte Núcleo', 'Montagem Núcleo'] },
  ];

  const getSeriesGroup = (sector: string) => SERIES_GROUPS.find(group => group.sectors.includes(normalizeSectorName(sector)));
  const getSeriesKey = (row: SeriesRow) => `${normalizeOp(row.op)}|${row.serieInicial}|${row.serieFinal}`;
  const getSeriesActivityKey = (row: SeriesRow) => row.atividade || 'SEM_CODIGO';
  const getSeriesOrderGroupKey = (row: SeriesRow) => `${normalizeOp(row.op)}|${getSeriesActivityKey(row)}|${normalizeText(row.setor)}`;
  const formatSeriesRange = (row: SeriesRow) => `${row.serieInicial}-${row.serieFinal}`;
  const formatSeriesDateList = (rows: SeriesRow[]) => rows
    .slice()
    .sort((a, b) => a.data.localeCompare(b.data) || a.setor.localeCompare(b.setor))
    .map(row => `${formatToBRLDate(row.data)} - ${row.setor}`)
    .join(' | ');
  const formatDateSeriesSequence = (rows: SeriesRow[]) => rows
    .slice()
    .sort((a, b) => a.data.localeCompare(b.data) || a.serieInicial - b.serieInicial || a.serieFinal - b.serieFinal)
    .map(row => `${formatToBRLDate(row.data)}: ${formatSeriesRange(row)}`)
    .join(' | ');
  const formatRangeList = (rows: SeriesRow[]) => rows
    .slice()
    .sort((a, b) => a.serieInicial - b.serieInicial || a.serieFinal - b.serieFinal)
    .map(formatSeriesRange)
    .join(', ');
  const compareRangeLists = (left: SeriesRow[], right: SeriesRow[]) => {
    const leftRanges = left.map(formatSeriesRange).sort();
    const rightRanges = right.map(formatSeriesRange).sort();
    return leftRanges.length === rightRanges.length && leftRanges.every((range, index) => range === rightRanges[index]);
  };

  const addDateSeriesOrderErrors = (rowsToValidate: SeriesRow[], results: SeriesValidationResult[]) => {
    const rowsByOpActivitySector = new Map<string, SeriesRow[]>();

    rowsToValidate
      .filter(row => Number.isFinite(row.serieInicial) && Number.isFinite(row.serieFinal) && row.serieInicial > 0 && row.serieFinal > 0)
      .forEach(row => {
        const key = getSeriesOrderGroupKey(row);
        const list = rowsByOpActivitySector.get(key) || [];
        list.push(row);
        rowsByOpActivitySector.set(key, list);
      });

    rowsByOpActivitySector.forEach(groupRows => {
      const dates = Array.from(new Set(groupRows.map(row => row.data))).sort();
      if (dates.length < 2) return;

      const first = groupRows[0];
      const sortedBySeries = groupRows
        .slice()
        .sort((a, b) => a.serieInicial - b.serieInicial || a.serieFinal - b.serieFinal || a.data.localeCompare(b.data));

      let cursor = 0;
      dates.forEach(date => {
        const actualRows = groupRows
          .filter(row => row.data === date)
          .sort((a, b) => a.serieInicial - b.serieInicial || a.serieFinal - b.serieFinal);
        const expectedRows = sortedBySeries.slice(cursor, cursor + actualRows.length);
        cursor += actualRows.length;

        if (compareRangeLists(actualRows, expectedRows)) return;

        const activityLabel = first.atividade ? `Atividade ${first.atividade}` : 'Atividade não informada';
        results.push({
          status: 'Erro',
          op: normalizeOp(first.op),
          grupo: 'Ordem Data/Série',
          lote: formatRangeList(actualRows),
          setores: `${first.setor} / ${activityLabel}`,
          qtd: actualRows.reduce((sum, row) => sum + normalizeQty(row.qtd), 0),
          serieInicial: Math.min(...actualRows.map(row => row.serieInicial)),
          serieFinal: Math.max(...actualRows.map(row => row.serieFinal)),
          datas: `${formatToBRLDate(date)} | sequência: ${formatDateSeriesSequence(groupRows)}`,
          observacao: `Série inicial fora da ordem das datas. Atual nesta data: ${formatRangeList(actualRows)}. Esperado para esta posição: ${formatRangeList(expectedRows)}. Regra: a menor data deve receber a menor série inicial dentro da mesma OP, atividade e setor.`
        });
      });
    });
  };

  const buildSeriesValidationResults = (rows: SeriesRow[], selection: SeriesValidationSelection = seriesValidationSelection) => {
    const results: SeriesValidationResult[] = [];
    const selectedGroupLabels = new Set([
      selection.tanque ? 'Tanque' : '',
      selection.ferragem ? 'Ferragem' : '',
      selection.nucleo ? 'Núcleo' : '',
    ].filter(Boolean));
    const relevantRows = rows.filter(row => {
      const group = getSeriesGroup(row.setor);
      return group ? selectedGroupLabels.has(group.label) : false;
    });

    if (selection.ordem) addDateSeriesOrderErrors(rows, results);

    relevantRows.forEach(row => {
      const tamanhoFaixa = row.serieFinal - row.serieInicial + 1;
      if (!Number.isFinite(row.serieInicial) || !Number.isFinite(row.serieFinal) || row.serieInicial <= 0 || row.serieFinal <= 0) {
        results.push({
          status: 'Erro', op: row.op, grupo: getSeriesGroup(row.setor)?.label || '-', lote: '-', setores: row.setor,
          qtd: row.qtd, serieInicial: row.serieInicial, serieFinal: row.serieFinal, datas: formatToBRLDate(row.data),
          observacao: 'Série inicial ou série final inválida.'
        });
      } else if (row.serieInicial > row.serieFinal) {
        results.push({
          status: 'Erro', op: row.op, grupo: getSeriesGroup(row.setor)?.label || '-', lote: `${row.serieInicial}-${row.serieFinal}`, setores: row.setor,
          qtd: row.qtd, serieInicial: row.serieInicial, serieFinal: row.serieFinal, datas: formatToBRLDate(row.data),
          observacao: 'Série inicial maior que a série final.'
        });
      } else if (normalizeQty(tamanhoFaixa) !== normalizeQty(row.qtd)) {
        results.push({
          status: 'Erro', op: row.op, grupo: getSeriesGroup(row.setor)?.label || '-', lote: `${row.serieInicial}-${row.serieFinal}`, setores: row.setor,
          qtd: row.qtd, serieInicial: row.serieInicial, serieFinal: row.serieFinal, datas: formatToBRLDate(row.data),
          observacao: `Quantidade incompatível com a faixa de série. A faixa possui ${tamanhoFaixa} peça(s), mas a linha está com ${row.qtd}.`
        });
      }
    });

    SERIES_GROUPS.filter(group => selectedGroupLabels.has(group.label)).forEach(group => {
      const rowsByOp = new Map<string, SeriesRow[]>();
      relevantRows.filter(row => group.sectors.includes(row.setor)).forEach(row => {
        const op = normalizeOp(row.op);
        const list = rowsByOp.get(op) || [];
        list.push(row);
        rowsByOp.set(op, list);
      });

      rowsByOp.forEach((opRows, op) => {
        const bySeries = new Map<string, SeriesRow[]>();
        opRows.forEach(row => {
          const key = getSeriesKey(row);
          const list = bySeries.get(key) || [];
          list.push(row);
          bySeries.set(key, list);
        });

        bySeries.forEach((serieRows, key) => {
          const first = serieRows[0];
          const sectorsFound = new Set(serieRows.map(row => row.setor));
          const missingSectors = group.sectors.filter(sector => !sectorsFound.has(sector));
          const duplicateSectors = group.sectors.filter(sector => serieRows.filter(row => row.setor === sector).length > 1);
          const qtds = Array.from(new Set(serieRows.map(row => normalizeQty(row.qtd))));
          const datesBySector = new Map<string, string>();
          serieRows.forEach(row => {
            if (!datesBySector.has(row.setor) || row.data < datesBySector.get(row.setor)!) datesBySector.set(row.setor, row.data);
          });
          const orderedDates = group.sectors.map(sector => datesBySector.get(sector)).filter(Boolean) as string[];
          const hasDateOrderError = orderedDates.some((date, index) => index > 0 && date < orderedDates[index - 1]);
          const setores = Array.from(sectorsFound).join(', ');
          const lote = `${first.serieInicial}-${first.serieFinal}`;

          if (missingSectors.length > 0) {
            results.push({
              status: 'Erro', op, grupo: group.label, lote, setores, qtd: first.qtd,
              serieInicial: first.serieInicial, serieFinal: first.serieFinal, datas: formatSeriesDateList(serieRows),
              observacao: `Esta faixa de série não apareceu em todos os setores do grupo. Setor(es) ausente(s): ${missingSectors.join(', ')}.`
            });
          }

          if (duplicateSectors.length > 0) {
            results.push({
              status: 'Erro', op, grupo: group.label, lote, setores, qtd: first.qtd,
              serieInicial: first.serieInicial, serieFinal: first.serieFinal, datas: formatSeriesDateList(serieRows),
              observacao: `A mesma faixa de série apareceu mais de uma vez no(s) setor(es): ${duplicateSectors.join(', ')}.`
            });
          }

          if (qtds.length > 1) {
            results.push({
              status: 'Erro', op, grupo: group.label, lote, setores, qtd: first.qtd,
              serieInicial: first.serieInicial, serieFinal: first.serieFinal, datas: formatSeriesDateList(serieRows),
              observacao: `A mesma faixa de série foi usada com quantidades diferentes: ${qtds.join(', ')}.`
            });
          }

          if (hasDateOrderError) {
            results.push({
              status: 'Erro', op, grupo: group.label, lote, setores, qtd: first.qtd,
              serieInicial: first.serieInicial, serieFinal: first.serieFinal, datas: formatSeriesDateList(serieRows),
              observacao: `A ordem das datas não segue o fluxo esperado: ${group.sectors.join(' → ')}.`
            });
          }

          if (missingSectors.length === 0 && duplicateSectors.length === 0 && qtds.length === 1 && !hasDateOrderError) {
            const hasRangeError = results.some(result => result.op === op && result.grupo === group.label && result.lote === lote && result.observacao.includes('Quantidade incompatível'));
            if (!hasRangeError) {
              results.push({
                status: 'OK', op, grupo: group.label, lote, setores: group.sectors.join(', '), qtd: first.qtd,
                serieInicial: first.serieInicial, serieFinal: first.serieFinal, datas: formatSeriesDateList(serieRows),
                observacao: 'Série consistente entre os setores do grupo.'
              });
            }
          }
        });

        const sortedRanges = Array.from(bySeries.values())
          .map(list => list[0])
          .sort((a, b) => a.serieInicial - b.serieInicial || a.serieFinal - b.serieFinal);
        for (let i = 1; i < sortedRanges.length; i += 1) {
          const previous = sortedRanges[i - 1];
          const current = sortedRanges[i];
          if (current.serieInicial <= previous.serieFinal && (current.serieInicial !== previous.serieInicial || current.serieFinal !== previous.serieFinal)) {
            results.push({
              status: 'Erro', op, grupo: group.label, lote: `${current.serieInicial}-${current.serieFinal}`, setores: '-', qtd: current.qtd,
              serieInicial: current.serieInicial, serieFinal: current.serieFinal, datas: '-',
              observacao: `Sobreposição de séries com a faixa ${previous.serieInicial}-${previous.serieFinal}.`
            });
          }
        }
      });
    });

    results.sort((a, b) => {
      if (a.status !== b.status) return a.status === 'Erro' ? -1 : 1;
      return a.op.localeCompare(b.op, undefined, { numeric: true }) || a.grupo.localeCompare(b.grupo) || a.lote.localeCompare(b.lote, undefined, { numeric: true });
    });
    setSeriesValidationResults(results);
  };

  const handleSeriesFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!Object.values(seriesValidationSelection).some(Boolean)) {
      setErrorInfo('Selecione pelo menos uma análise em “O que deseja validar?” antes de importar o arquivo.');
      if (seriesFileInputRef.current) seriesFileInputRef.current.value = '';
      return;
    }
    setErrorInfo(null);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const buffer = evt.target?.result;
        const wb = XLSX.read(buffer, { type: 'array', cellDates: true, dateNF: 'dd/MM/yyyy' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const opAliases = ['OP-Pai', 'OP Pai', 'OPPAI', 'OP', 'Nro OP', 'NRO OP', 'Nro. OP'];
        const dateAliases = ['Dt.Programada', 'Dt Programada', 'Data Programada', 'DATA PROGRAMADA', 'DT PROGRAMADA', 'Dia', 'Data'];
        const sectorAliases = ['Descr.Atividade', 'Descr Atividade', 'Descricao Atividade', 'Descrição Atividade', 'Descrição (Atividade)', 'Descr. Atividade', 'Desc Atividade', 'Setor'];
        const codAliases = ['Atividade', 'Cod.Atividade', 'Cod Atividade', 'COD ATIVIDADE', 'Codigo Atividade', 'Cód. Atividade', 'Cód Atividade', 'Cod Sankhya', 'COD SANKHYA', 'Código Sankhya'];
        const qtdAliases = ['Qtd.Programada', 'Qtd Programada', 'Quantidade Programada', 'QTD PROGRAMADA', 'Qtd', 'Quantidade'];
        const serieInicialAliases = ['Série Inicial', 'Serie Inicial', 'SERIE INICIAL', 'Série Inicial ', 'Serie Inicial '];
        const serieFinalAliases = ['Série Final', 'Serie Final', 'SERIE FINAL', 'Série Final ', 'Serie Final '];
        const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: false, dateNF: 'dd/MM/yyyy' });
        const headerRowIndex = findHeaderRowIndex(rows, [opAliases, dateAliases, [...sectorAliases, ...codAliases], qtdAliases, serieInicialAliases, serieFinalAliases]);
        if (headerRowIndex < 0) {
          setErrorInfo('Não encontrei as colunas necessárias. O arquivo precisa ter OP-Pai, Dt.Programada, Atividade/Descr.Atividade, Qtd.Programada, Série Inicial e Série Final.');
          setSeriesRows([]);
          setSeriesValidationResults([]);
          return;
        }
        const headers = rows[headerRowIndex];
        const parsedRows: SeriesRow[] = rows.slice(headerRowIndex + 1).map(row => {
          const opValue = getCellFromRowArray(headers, row, opAliases);
          const dateValue = getCellFromRowArray(headers, row, dateAliases);
          const sectorValue = getCellFromRowArray(headers, row, sectorAliases);
          const codValue = getCellFromRowArray(headers, row, codAliases);
          const setor = normalizeSectorName(mapCodToSetor(codValue, sectorValue));
          return {
            op: normalizeOp(opValue),
            data: parseExcelDate(dateValue) || '',
            setor,
            atividade: normalizeSankhyaCod(codValue),
            qtd: parseNumber(getCellFromRowArray(headers, row, qtdAliases)),
            serieInicial: parseNumber(getCellFromRowArray(headers, row, serieInicialAliases)),
            serieFinal: parseNumber(getCellFromRowArray(headers, row, serieFinalAliases)),
            rawSetor: String(sectorValue ?? '').trim()
          };
        }).filter(row => row.op && row.data && row.setor && row.qtd > 0);

        if (parsedRows.length === 0) {
          setErrorInfo('Encontrei o cabeçalho, mas nenhuma linha válida para validar séries.');
          setSeriesRows([]);
          setSeriesValidationResults([]);
          return;
        }

        const programacaoOps = new Set(
          (calculatedSteps.length > 0 ? calculatedSteps.map(step => step.op) : rawOPs.map(op => op.op))
            .map(op => normalizeOp(op))
            .filter(Boolean)
        );

        if (programacaoOps.size === 0) {
          setErrorInfo('Gere ou importe a programação antes de validar séries. A aba Validar Série só analisa OPs existentes na aba Programação.');
          setSeriesRows([]);
          setSeriesValidationResults([]);
          return;
        }

        const filteredRows = parsedRows.filter(row => programacaoOps.has(normalizeOp(row.op)));

        if (filteredRows.length === 0) {
          setErrorInfo('Nenhuma OP do arquivo de séries corresponde às OPs existentes na aba Programação.');
          setSeriesRows([]);
          setSeriesValidationResults([]);
          return;
        }

        setSeriesRows(filteredRows);
        buildSeriesValidationResults(filteredRows);
      } catch (error) {
        console.error(error);
        setErrorInfo('Não foi possível ler o arquivo de séries. Envie um .xls ou .xlsx válido.');
      }
    };
    reader.onerror = () => setErrorInfo('Erro ao carregar o arquivo de séries. Tente novamente.');
    reader.readAsArrayBuffer(file);
    if (seriesFileInputRef.current) seriesFileInputRef.current.value = '';
  };

  const toggleSeriesValidation = (key: keyof SeriesValidationSelection) => {
    const nextSelection = { ...seriesValidationSelection, [key]: !seriesValidationSelection[key] };
    setSeriesValidationSelection(nextSelection);
    if (seriesRows.length > 0 && Object.values(nextSelection).some(Boolean)) {
      buildSeriesValidationResults(seriesRows, nextSelection);
    } else if (!Object.values(nextSelection).some(Boolean)) {
      setSeriesValidationResults([]);
    }
  };

  const openValidationModal = () => {
    if (activeTab === 'nucleoTri') setIsNucleoTriValidationOpen(true);
    else setIsValidationModalOpen(true);
    setErrorInfo(null);
  };

  // Importação independente da programação calculada / validação Sankhya.
  const handleNucleoTriUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorInfo(null);
    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
      const imported = parseNucleoTriWorkbook(workbook);
      setNucleoTriEntries(imported.entries); // Nova importação substitui apenas a aba Núcleo TRI.
      setNucleoTriSource(`${file.name} • ${imported.sheetName}`);
      setNucleoTriIgnored(imported.ignoredWithoutOp);
    } catch (error) {
      console.error(error);
      setErrorInfo(error instanceof Error ? error.message : 'Não foi possível importar a programação Núcleo TRI.');
    } finally {
      if (nucleoTriFileInputRef.current) nucleoTriFileInputRef.current.value = '';
    }
  };


  // Sankhya do Núcleo TRI: arquivo e resultados próprios, sem alterar a validação principal.
  const handleNucleoTriValidationUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setErrorInfo(null);
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true, dateNF: 'dd/MM/yyyy' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '', raw: false, dateNF: 'dd/MM/yyyy' });
      const opAliases = ['OP-Pai', 'OP Pai', 'OPPAI', 'OP Pai ', 'OP', 'Nro OP', 'NRO OP', 'Nro. OP'];
      const dateAliases = ['Dt.Programada', 'Dt Programada', 'Data Programada', 'DATA PROGRAMADA', 'DT PROGRAMADA', 'Dia', 'Data'];
      const sectorAliases = ['Descr.Atividade', 'Descr Atividade', 'Descricao Atividade', 'Descrição Atividade', 'Descrição (Atividade)', 'Descr. Atividade', 'Desc Atividade', 'Setor'];
      const codeAliases = ['Atividade', 'Cod.Atividade', 'Cod Atividade', 'COD ATIVIDADE', 'Codigo Atividade', 'Cód. Atividade', 'Cód Atividade', 'Cod Sankhya', 'COD SANKHYA', 'Código Sankhya'];
      const qtyAliases = ['Qtd.Programada', 'Qtd Programada', 'Quantidade Programada', 'QTD PROGRAMADA', 'Qtd', 'Quantidade'];
      const linhaAliases = ['Linha Prod', 'Linha Produção', 'Linha Producao', 'Linha'];
      const headerIndex = findHeaderRowIndex(rows, [opAliases, dateAliases, [...sectorAliases, ...codeAliases]]);
      if (headerIndex < 0) throw new Error('Cabeçalho do Sankhya não encontrado. São necessárias as colunas OP-Pai, Dt.Programada, Atividade ou Descr.Atividade e Qtd.Programada.');
      const headers = rows[headerIndex];
      const parsed: NucleoTriSankhyaRow[] = rows.slice(headerIndex + 1).map(row => {
        const sector = getCellFromRowArray(headers, row, sectorAliases);
        const code = getCellFromRowArray(headers, row, codeAliases);
        return {
          op: normalizeOp(getCellFromRowArray(headers, row, opAliases)),
          data: parseExcelDate(getCellFromRowArray(headers, row, dateAliases)) || '',
          setor: normalizeSectorName(mapCodToSetor(code, sector)),
          qtd: parseNumber(getCellFromRowArray(headers, row, qtyAliases)),
          linha: String(getCellFromRowArray(headers, row, linhaAliases) ?? '').trim().toUpperCase(),
        };
      }).filter(row => row.op && row.data && row.setor);
      if (!parsed.length) throw new Error('Nenhuma linha válida com OP, data e atividade encontrada no relatório do Sankhya.');
      setNucleoTriSankhyaRows(parsed);
    } catch (error) {
      console.error(error);
      setErrorInfo(error instanceof Error ? error.message : 'Não foi possível importar o relatório do Sankhya.');
    } finally {
      if (nucleoTriValidationFileInputRef.current) nucleoTriValidationFileInputRef.current.value = '';
    }
  };

  const nucleoTriValidation = useMemo<NucleoTriValidationResult[]>(
    () => validateNucleoTri(nucleoTriEntries, nucleoTriSankhyaRows, nucleoTriSector),
    [nucleoTriEntries, nucleoTriSankhyaRows, nucleoTriSector]
  );
  const nucleoTriValidationByKey = useMemo(() => new Map(
    nucleoTriValidation.filter(row => row.dataPainel).map(row => [`${row.op}|${row.dataPainel}`, row])
  ), [nucleoTriValidation]);
  const nucleoTriValidationCounts = useMemo(() => nucleoTriValidation.reduce((acc, row) => {
    acc[row.status] = (acc[row.status] || 0) + 1;
    return acc;
  }, {} as Record<ValidationStatus, number>), [nucleoTriValidation]);
  const visibleNucleoTriValidation = useMemo(() => nucleoTriValidation.filter(row => {
    if (!nucleoTriOnlyErrors && !nucleoTriOnlyPartial) return true;
    return (nucleoTriOnlyErrors && ERROR_STATUSES.includes(row.status)) || (nucleoTriOnlyPartial && row.status === PARTIAL_STATUS);
  }), [nucleoTriValidation, nucleoTriOnlyErrors, nucleoTriOnlyPartial]);

  // Contagem de DIAS distintos no arquivo inteiro, independentemente dos filtros.
  // O selo 2x significa 2 datas diferentes, nunca 2 registros no mesmo dia.
  const nucleoTriDatesByOp = useMemo(() => {
    const result = new Map<string, Set<string>>();
    nucleoTriEntries.forEach(({ op, data }) => {
      if (!result.has(op)) result.set(op, new Set());
      result.get(op)!.add(data);
    });
    return result;
  }, [nucleoTriEntries]);

  const nucleoTriMultipleOps = useMemo(
    () => [...nucleoTriDatesByOp.values()].filter(dates => dates.size > 1).length,
    [nucleoTriDatesByOp]
  );

  const nucleoTriFilterCount = [nucleoTriOpFilter.trim(), nucleoTriDateStart, nucleoTriDateEnd].filter(Boolean).length + Number(nucleoTriOnlyMultipleDates);

  const filteredNucleoTri = useMemo(() => {
    const result = nucleoTriEntries.filter(entry =>
      (!nucleoTriOpFilter.trim() || entry.op.includes(nucleoTriOpFilter.trim())) &&
      (!nucleoTriDateStart || entry.data >= nucleoTriDateStart) &&
      (!nucleoTriDateEnd || entry.data <= nucleoTriDateEnd) &&
      (!nucleoTriOnlyMultipleDates || (nucleoTriDatesByOp.get(entry.op)?.size ?? 0) > 1) &&
      ((!nucleoTriOnlyErrors && !nucleoTriOnlyPartial) || nucleoTriSankhyaRows.length === 0 ||
        (nucleoTriOnlyErrors && ERROR_STATUSES.includes(nucleoTriValidationByKey.get(`${entry.op}|${entry.data}`)?.status as ValidationStatus)) ||
        (nucleoTriOnlyPartial && nucleoTriValidationByKey.get(`${entry.op}|${entry.data}`)?.status === PARTIAL_STATUS))
    );
    // A lista é copiada antes de ordenar para nunca alterar o conteúdo importado.
    return result.sort((a, b) => {
      const compareOp = () => a.op.localeCompare(b.op, undefined, { numeric: true, sensitivity: 'base' });
      const compareData = () => a.data.localeCompare(b.data);
      const { key, direction } = nucleoTriSortConfig;
      if (key === 'opDate') return compareOp() || compareData();
      const cmp = key === 'quantidade'
        ? a.quantidade - b.quantidade
        : key === 'op' ? compareOp()
        : key === 'data' ? compareData()
        : key === 'status' ? (nucleoTriValidationByKey.get(`${a.op}|${a.data}`)?.status || 'Sem validação').localeCompare(nucleoTriValidationByKey.get(`${b.op}|${b.data}`)?.status || 'Sem validação')
        : String(a[key]).localeCompare(String(b[key]), undefined, { numeric: true, sensitivity: 'base' });
      return cmp * (direction === 'asc' ? 1 : -1) || compareOp() || compareData();
    });
  }, [nucleoTriEntries, nucleoTriOpFilter, nucleoTriDateStart, nucleoTriDateEnd, nucleoTriOnlyMultipleDates, nucleoTriDatesByOp, nucleoTriSortConfig, nucleoTriSankhyaRows.length, nucleoTriOnlyErrors, nucleoTriOnlyPartial, nucleoTriValidationByKey]);

  // Indica o início de cada grupo de OP e alterna seu fundo sem buscas quadráticas.
  const nucleoTriGroupStyles = useMemo(() => {
    let lastOp = '';
    let groupNumber = -1;
    return filteredNucleoTri.map(({ op }) => {
      const isFirstInOpGroup = op !== lastOp;
      if (isFirstInOpGroup) { groupNumber++; lastOp = op; }
      return { isFirstInOpGroup, toneClass: groupNumber % 2 === 0 ? 'bg-brand-card/40' : 'bg-brand-panel/65' };
    });
  }, [filteredNucleoTri]);

  const handleNucleoTriSort = (key: Exclude<NucleoTriSortKey, 'opDate'>) => {
    setNucleoTriSortConfig(current => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc',
    }));
  };

  const renderNucleoTriHeader = (label: string, key: Exclude<NucleoTriSortKey, 'opDate'>, width: string) => (
    <th className={`font-bold ${width}`}>
      <button type="button" onClick={() => handleNucleoTriSort(key)}
        className="tab-button flex items-center gap-2 rounded-md text-left transition-colors hover:text-brand-accent"
        title={`Ordenar por ${label}`}>
        <span>{label}</span>
        <span className="text-sm text-brand-accent/80">{nucleoTriSortConfig.key !== key ? '↕' : nucleoTriSortConfig.direction === 'asc' ? '↑' : '↓'}</span>
      </button>
    </th>
  );

  // Importação independente: substitui integralmente a relação de status, sem alterar a programação.
  const handleOpStatusUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    event.target.value = '';
    setErrorInfo(null);
    setOpStatusImportFeedback(null);
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const worksheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!worksheet) throw new Error('O arquivo não contém uma planilha válida.');
      const rows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, defval: '', raw: false });
      if (String(rows[2]?.[1] ?? '').trim().toUpperCase() !== 'OP' ||
          String(rows[2]?.[9] ?? '').trim().toUpperCase() !== 'STATUS') {
        throw new Error('Formato inválido: a linha 3 deve conter OP na coluna B e Status na coluna J.');
      }
      const imported: Record<string, string> = {};
      const importedDetails: OpStatusDetailsByOp = {};
      let validRows = 0;
      for (const row of rows.slice(3)) {
        const op = normalizeOp(row?.[1]);
        const status = String(row?.[9] ?? '').trim();
        if (!op) continue;
        // Complementa a OP com cliente, potência, referência e faixas de séries.
        // A regra existente de importar/validar os status continua independente.
        appendStatusDetails(importedDetails, op, row);
        if (!status) continue;
        if (Object.prototype.hasOwnProperty.call(imported, op) && imported[op] !== status) {
          throw new Error(`A OP ${op} aparece com status diferentes no arquivo. Corrija antes de importar.`);
        }
        imported[op] = status;
        validRows++;
      }
      if (validRows === 0) throw new Error('Nenhuma OP com status foi encontrada a partir da linha 4.');

      // Status e metadados precisam ser salvos juntos; se falhar, restaurar ambos.
      const previousStatuses = window.localStorage.getItem(STORAGE_KEYS.opStatuses);
      const previousDetails = window.localStorage.getItem(STORAGE_KEYS.opStatusDetails);
      try {
        window.localStorage.setItem(STORAGE_KEYS.opStatusDetails, JSON.stringify(importedDetails));
        window.localStorage.setItem(STORAGE_KEYS.opStatuses, JSON.stringify(imported));
      } catch {
        try {
          if (previousDetails === null) window.localStorage.removeItem(STORAGE_KEYS.opStatusDetails);
          else window.localStorage.setItem(STORAGE_KEYS.opStatusDetails, previousDetails);
          if (previousStatuses === null) window.localStorage.removeItem(STORAGE_KEYS.opStatuses);
          else window.localStorage.setItem(STORAGE_KEYS.opStatuses, previousStatuses);
        } catch { /* O navegador pode estar com armazenamento indisponível. */ }
        throw new Error('Não foi possível salvar os status e séries no navegador. A importação anterior foi preservada.');
      }

      setOpStatusDetails(importedDetails);
      setOpStatuses(imported);
      const uniqueCount = Object.keys(imported).length;
      const rangeCount = Object.values(importedDetails).reduce((total, details) => total + details.faixas.length, 0);
      setOpStatusImportFeedback({
        kind: 'success',
        fileName: file.name,
        message: `${uniqueCount.toLocaleString('pt-BR')} ${uniqueCount === 1 ? 'OP importada e salva' : 'OPs importadas e salvas'} com sucesso. ${rangeCount.toLocaleString('pt-BR')} faixa(s) de séries disponíveis para exportação. Os status anteriores foram substituídos.`,
      });
    } catch (error) {
      setOpStatusImportFeedback({
        kind: 'error',
        fileName: file.name,
        message: `${error instanceof Error ? error.message : 'Não foi possível importar os status das OPs.'} A relação anterior foi preservada.`,
      });
    }
  };

  const handleDirectFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorInfo(null);
    setDirectImportFeedback('');
    try {
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: false });
      const aliases = [['Data'], ['Setor'], ['OP'], ['Linha'], ['Programado']];
      const sheets = wb.SheetNames.map(name => ({
        name,
        rows: XLSX.utils.sheet_to_json<any[]>(wb.Sheets[name], { header: 1, defval: '', raw: true }),
      }));
      const sheet = sheets.find(item => findHeaderRowIndex(item.rows, aliases) >= 0);
      if (!sheet) throw new Error('O arquivo precisa conter as colunas Data, Setor, OP, Linha e Programado.');
      const headerIndex = findHeaderRowIndex(sheet.rows, aliases);
      const headers = sheet.rows[headerIndex];
      const sectorMap: Record<string, string> = {
        ATCHAPA: 'Bobinagem AT', ATMON: 'Bobinagem AT', ATTRI: 'Bobinagem AT',
        BTCHAPA: 'Bobinagem BT', BTMON: 'Bobinagem BT', BTTRI: 'Bobinagem BT',
        ESTAMPARIA: 'Estamparia', ISOLANTE: 'Isolante',
        MFMON: 'Montagem Final', MFTRI: 'Montagem Final',
        MONTNUCLEOEMPILHADO: 'Montagem Núcleo', MONTNUCLEOJENCORE: 'Montagem Núcleo',
        MPAMON: 'MPA', MPATRI: 'MPA',
        NUCLEOEMPILHADO: 'Corte Núcleo', NUCLEOJENCORE: 'Corte Núcleo',
        PINTURA: 'Pintura Tanque', SOLDA: 'Solda Tanque',
        FERRAGEM: 'Ferragem',
      };
      const steps: OPStep[] = [];
      let ignored = 0;
      let ferragem = 0;
      sheet.rows.slice(headerIndex + 1).forEach((row, index) => {
        const [dateValue, sectorValue, opValue, lineValue, qtyValue] = aliases.map(group => getCellFromRowArray(headers, row, group));
        if ([dateValue, sectorValue, opValue, lineValue, qtyValue].every(value => String(value ?? '').trim() === '')) return;
        const line = String(lineValue ?? '').trim().toUpperCase();
        const normalizedSector = normalizeText(sectorValue);
        if (normalizedSector === 'PINTURAFERRAGEM' || normalizedSector === 'FERRAGEM') {
          ignored++;
          return;
        }
        const rowNumber = headerIndex + index + 2;
        const op = normalizeOp(opValue);
        const sector = sectorMap[normalizedSector];
        const parsed = typeof dateValue === 'number'
          ? XLSX.SSF.parse_date_code(dateValue, { date1904: !!wb.Workbook?.WBProps?.date1904 })
          : null;
        const date = parsed
          ? [String(parsed.y).padStart(4, '0'), String(parsed.m).padStart(2, '0'), String(parsed.d).padStart(2, '0')].join('-')
          : typeof dateValue === 'number' ? null : parseExcelDate(dateValue);
        const qty = typeof qtyValue === 'number' ? qtyValue : Number(String(qtyValue ?? '').trim().replace(',', '.'));
        if (!op || !line || !date || !sector || String(qtyValue ?? '').trim() === '' || !Number.isFinite(qty) || qty < 0) {
          throw new Error('Linha ' + rowNumber + ' inválida: confira Data, Setor (' + sectorValue + '), OP, Linha e Programado.');
        }
        const add = (stepName: string) => steps.push({
          id: 'direta:' + rowNumber + ':' + stepName,
          op, linha: line, qtd_mf: qty, data_mf: date, stepName, calculatedDate: date, usedDate: date,
        });
        add(sector);
        if (sector === 'Isolante') { add('Ferragem'); ferragem++; }
      });
      if (!steps.length) throw new Error('Nenhum registro válido após aplicar as regras de importação.');
      // Só substitui a programação após validar o arquivo inteiro.
      const consolidatedSteps = consolidateDirectSteps(steps);
      setRawOPs([]);
      setCalculatedSteps(consolidatedSteps);
      setSankhyaRows([]);
      setValidationResults([]);
      setSeriesRows([]);
      setSeriesValidationResults([]);
      setShowOnlyErrors(false);
      setShowOnlyPartial(false);
      setActiveTab('programacao');
      setDirectImportFeedback(consolidatedSteps.length + ' registros importados de ' + file.name + ' (' + (steps.length - consolidatedSteps.length) + ' linhas consolidadas; ' + ferragem + ' registros de Ferragem gerados antes da consolidação; ' + ignored + ' ignorados).');
    } catch (error) {
      setErrorInfo((error instanceof Error ? error.message : 'Não foi possível importar a programação.') + ' A programação anterior foi preservada.');
    }
  };

  const handleEditDirectDate = (step: OPStep) => {
    const date = window.prompt('Data programada (AAAA-MM-DD)', step.usedDate);
    if (date === null) return;
    const cleanDate = date.trim();
    const parsedDate = parseExcelDate(cleanDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) || parsedDate !== cleanDate) {
      setErrorInfo('Informe uma data válida no formato AAAA-MM-DD.');
      return;
    }
    const updated = consolidateDirectSteps(calculatedSteps.map(item => item.id === step.id
      ? { ...item, manualDate: cleanDate, usedDate: cleanDate }
      : item));
    setCalculatedSteps(updated);
    setSeriesRows([]);
    setSeriesValidationResults([]);
    if (sankhyaRows.length > 0) buildValidationResults(sankhyaRows, updated);
    setErrorInfo(null);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setErrorInfo(null);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const buffer = evt.target?.result;
        const wb = XLSX.read(buffer, { type: 'array', cellDates: true, dateNF: 'yyyy-mm-dd' });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];
        const data = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: '' });

        const parsedOPs: RawOP[] = data.map((row) => {
          const data_mf_raw = getCellValue(row, ['DATA_MF', 'DATA MF', 'Data MF', 'Data Montagem Final']);
          const parsedDate = parseExcelDate(data_mf_raw) || '';
          return {
            op: String(getCellValue(row, ['OP', 'ORDEM', 'ORDEM PRODUCAO', 'ORDEM DE PRODUCAO']) ?? '').trim(),
            linha: String(getCellValue(row, ['LINHA', 'Linha']) ?? '').trim().toUpperCase(),
            data_mf: parsedDate,
            qtd_mf: parseNumber(getCellValue(row, ['QTD_MF', 'QTD MF', 'QTD', 'QUANTIDADE', 'Quantidade MF'])),
            // Metadados opcionais: não interferem nos cálculos nem na importação antiga.
            serie: String(getCellValue(row, ['SÉRIE', 'SERIE', 'SERIES']) ?? '').trim(),
            serieInicial: String(getCellValue(row, ['SÉRIE INICIAL', 'SERIE INICIAL', 'SERIE_INICIAL']) ?? '').trim(),
            serieFinal: String(getCellValue(row, ['SÉRIE FINAL', 'SERIE FINAL', 'SERIE_FINAL']) ?? '').trim(),
            potencia: String(getCellValue(row, ['POTÊNCIA', 'POTENCIA', 'POTÊNCIA KVA', 'POTENCIA KVA', 'POT']) ?? '').trim(),
            referencia: String(getCellValue(row, ['COD_REFERENCIA', 'COD REFERENCIA', 'CÓD. REFERÊNCIA', 'REFERÊNCIA', 'REFERENCIA', 'REF']) ?? '').trim(),
            cliente: String(getCellValue(row, ['CLIENTE', 'NOME CLIENTE', 'RAZÃO SOCIAL', 'RAZAO SOCIAL']) ?? '').trim(),
          };
        }).filter(op => op.op && op.data_mf);

        if (parsedOPs.length === 0) {
          setErrorInfo('Nenhuma OP carregada. Verifique se o Excel tem as colunas OP, LINHA, DATA_MF e QTD_MF.');
          setRawOPs([]);
          return;
        }

        setRawOPs(parsedOPs);
        setDirectImportFeedback('');
        setCalculatedSteps([]);
        setSankhyaRows([]);
        setValidationResults([]);
      } catch (error) {
        console.error(error);
        setErrorInfo('Não foi possível ler o arquivo. Envie um Excel .xlsx válido.');
      }
    };
    reader.onerror = () => setErrorInfo('Erro ao carregar o arquivo. Tente novamente.');
    reader.readAsArrayBuffer(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const getUniqueStepKey = (step: OPStep) => {
    // Regra de duplicidade: a mesma OP pode repetir em datas diferentes
    // e no mesmo dia em setores diferentes. O que não pode repetir é:
    // OP + Data Programada + Setor.
    return `${step.op}|${step.usedDate}|${step.stepName}`;
  };

  const removeDuplicateSteps = (steps: OPStep[]) => {
    const uniqueSteps = new Map<string, OPStep>();

    steps.forEach(step => {
      const key = getUniqueStepKey(step);
      if (!uniqueSteps.has(key)) {
        uniqueSteps.set(key, step);
      }
    });

    return Array.from(uniqueSteps.values());
  };

  const handleRunTestProgramming = () => {
    if (!testMfDate) {
      setErrorInfo('Informe a data da Montagem Final para testar a programação.');
      setTimeout(() => setErrorInfo(null), 2500);
      return;
    }

    const simulatedOP: RawOP = {
      op: 'TESTE',
      linha: '',
      data_mf: testMfDate,
      qtd_mf: 0,
    };

    setTestSteps(applyOptionalStepsConfig(generateStepsForOP(simulatedOP, validDaysConfig), optionalStepsConfig));
  };

  const handleOpenTestModal = () => {
    setIsTestModalOpen(true);
    setErrorInfo(null);
  };

  const handleCloseTestModal = () => {
    setIsTestModalOpen(false);
    setTestMfDate('');
    setTestSteps([]);
  };

  const handleSaveOptionalSteps = (newConfig: OptionalStepsConfig) => {
    setOptionalStepsConfig(newConfig);

    if (rawOPs.length > 0) {
      const manualOverrides = new Map<string, string>();
      calculatedSteps.forEach(step => {
        if (step.manualDate) manualOverrides.set(step.id, step.manualDate);
      });

      let refreshedSteps = rawOPs.flatMap(op =>
        applyOptionalStepsConfig(generateStepsForOP(op, validDaysConfig), newConfig)
      );

      refreshedSteps = refreshedSteps.map(step => {
        const manualDate = manualOverrides.get(step.id);
        return manualDate ? { ...step, manualDate, usedDate: manualDate } : step;
      });

      const uniqueSteps = removeDuplicateSteps(refreshedSteps);
      setCalculatedSteps(uniqueSteps);
      if (sankhyaRows.length > 0) buildValidationResults(sankhyaRows, uniqueSteps);
    }

    setIsOptionalStepsOpen(false);
  };

  const handleGenerate = () => {
    if (isDirectProgramming) {
      setErrorInfo('A programação direta já está pronta. As datas originais não são recalculadas.');
      return;
    }
    if (rawOPs.length === 0) {
      setErrorInfo('Importe um arquivo Excel primeiro!');
      setTimeout(() => setErrorInfo(null), 3000);
      return;
    }
    
    setErrorInfo(null);
    let newSteps: OPStep[] = [];
    rawOPs.forEach(op => {
      const opSteps = applyOptionalStepsConfig(generateStepsForOP(op, validDaysConfig), optionalStepsConfig);
      newSteps.push(...opSteps);
    });

    if (calculatedSteps.length > 0) {
      const manualOverrides = new Map<string, string>();
      calculatedSteps.forEach(s => {
        if (s.manualDate) {
          manualOverrides.set(s.id, s.manualDate);
        }
      });

      newSteps = newSteps.map(s => {
        if (manualOverrides.has(s.id)) {
          return { ...s, manualDate: manualOverrides.get(s.id)!, usedDate: manualOverrides.get(s.id)! };
        }
        return s;
      });
    }

    const uniqueSteps = removeDuplicateSteps(newSteps);
    setCalculatedSteps(uniqueSteps);
    if (sankhyaRows.length > 0) {
      buildValidationResults(sankhyaRows, uniqueSteps);
    }
  };


  const filteredSteps = useMemo(() => {
    const matchesDirectFilters = (step: OPStep, ignoreDate = false) => {
      if (!ignoreDate) {
        if (filters.dateStart && step.usedDate < filters.dateStart) return false;
        if (filters.dateEnd && step.usedDate > filters.dateEnd) return false;
      }
      if (filters.sector && !getSectorsForFilter(filters.sector).includes(step.stepName)) return false;
      if (filters.linha && step.linha !== filters.linha) return false;
      if (filters.op && !step.op.toLowerCase().includes(filters.op.toLowerCase())) return false;
      if (filters.opStatus && (opStatuses[normalizeOp(step.op)] || 'Não informado') !== filters.opStatus) return false;
      return true;
    };

    const directSteps = calculatedSteps.filter(step => matchesDirectFilters(step));

    if (!filters.sector || showOnlyErrors || showOnlyPartial) {
      return directSteps;
    }

    const opsInFilter = new Set(directSteps.map(step => step.op));
    if (opsInFilter.size === 0) return directSteps;

    return calculatedSteps.filter(step => opsInFilter.has(step.op) && matchesDirectFilters(step, true));
  }, [calculatedSteps, filters, showOnlyErrors, showOnlyPartial, opStatuses]);

  const sectorFilterOptions = useMemo(() => getSectorFilterOptions(), []);
  const opStatusOptions = useMemo(() => Array.from(new Set(Object.values(opStatuses))).sort((a, b) => a.localeCompare(b, 'pt-BR')), [opStatuses]);

  const defaultSortedSteps = useMemo(() => {
    const groupFirstDate = new Map<string, string>();
    filteredSteps.forEach(step => {
      const groupKey = getGroupedStepKey(step);
      const currentDate = groupFirstDate.get(groupKey);
      if (!currentDate || step.usedDate < currentDate) {
        groupFirstDate.set(groupKey, step.usedDate);
      }
    });

    return [...filteredSteps].sort((a, b) => {
      const opCompare = a.op.localeCompare(b.op, undefined, { numeric: true });
      if (opCompare !== 0) return opCompare;

      const qtyCompare = normalizeQty(a.qtd_mf) - normalizeQty(b.qtd_mf);
      if (qtyCompare !== 0) return qtyCompare;

      const dateA = groupFirstDate.get(getGroupedStepKey(a)) || a.usedDate;
      const dateB = groupFirstDate.get(getGroupedStepKey(b)) || b.usedDate;
      if (dateA !== dateB) return dateA.localeCompare(dateB);

      const groupCompare = getSectorGroupOrder(a.stepName) - getSectorGroupOrder(b.stepName);
      if (groupCompare !== 0) return groupCompare;

      const sectorOrderCompare = getSectorOrderInsideGroup(a.stepName) - getSectorOrderInsideGroup(b.stepName);
      if (sectorOrderCompare !== 0) return sectorOrderCompare;

      if (a.usedDate !== b.usedDate) return a.usedDate.localeCompare(b.usedDate);
      if (a.stepName !== b.stepName) return a.stepName.localeCompare(b.stepName);
      return a.linha.localeCompare(b.linha);
    });
  }, [filteredSteps]);


  const duplicateOpCounts = useMemo(() => {
    const counts = new Map<string, number>();
    defaultSortedSteps.forEach(step => {
      counts.set(step.op, (counts.get(step.op) || 0) + 1);
    });
    return counts;
  }, [defaultSortedSteps]);

  const getRowKey = (step: OPStep) => step.id.startsWith('direta:') ? step.id : `${step.op}|${step.data_mf}|${step.usedDate}|${step.stepName}|${step.qtd_mf}|${step.linha}`;

  const copyValue = async (value: string | number, label: string, rowKey: string) => {
    const text = String(value);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedValue(`${label}:${text}`);
      setCopiedRowKey(rowKey);
      setTimeout(() => setCopiedValue(null), 1200);
    } catch (error) {
      console.error(error);
      setErrorInfo(`Não foi possível copiar ${label}.`);
      setTimeout(() => setErrorInfo(null), 2500);
    }
  };

  const visibleValidationResults = useMemo(() => {
    if (!showOnlyErrors && !showOnlyPartial) return validationResults;
    return validationResults.filter(result => {
      const isError = ERROR_STATUSES.includes(result.status);
      const isPartial = result.status === PARTIAL_STATUS;
      return (showOnlyErrors && isError) || (showOnlyPartial && isPartial);
    });
  }, [validationResults, showOnlyErrors, showOnlyPartial]);

  const validationCounts = useMemo(() => {
    return validationResults.reduce((acc, result) => {
      acc[result.status] = (acc[result.status] || 0) + 1;
      return acc;
    }, {} as Record<ValidationStatus, number>);
  }, [validationResults]);


  const visibleSeriesValidationResults = useMemo(() => {
    if (!showOnlySeriesErrors) return seriesValidationResults;
    return seriesValidationResults.filter(result => result.status === 'Erro');
  }, [seriesValidationResults, showOnlySeriesErrors]);

  const seriesValidationCounts = useMemo(() => {
    return seriesValidationResults.reduce((acc, result) => {
      acc[result.status] = (acc[result.status] || 0) + 1;
      return acc;
    }, {} as Record<SeriesValidationStatus, number>);
  }, [seriesValidationResults]);

  const validationByPanelKey = useMemo(() => {
    const map = new Map<string, ValidationResult>();
    validationResults.forEach(result => {
      if (!result.dataPainel) return;
      map.set(getValidationKey(result.op, result.dataPainel, result.setor), result);
    });
    return map;
  }, [validationResults]);

  const getMainValidationInfo = (step: OPStep): MainValidationInfo | null => {
    if (sankhyaRows.length === 0) return null;
    const result = validationByPanelKey.get(getValidationKey(step.op, step.usedDate, step.stepName));
    if (!result) return { status: 'Não programado', observacao: 'Não encontrado no relatório do Sankhya.' };
    return { status: result.status, dataSistema: result.dataSistema, observacao: result.observacao };
  };


  const baseDisplayedSteps = useMemo(() => {
    if (sankhyaRows.length === 0) return defaultSortedSteps;

    return defaultSortedSteps.filter(step => {
      const status = getMainValidationInfo(step)?.status;
      if (!status) return false;
      const isError = ERROR_STATUSES.includes(status);
      const isPartial = status === PARTIAL_STATUS;

      if (showOnlyErrors || showOnlyPartial) {
        return (showOnlyErrors && isError) || (showOnlyPartial && isPartial);
      }

      return true;
    });
  }, [defaultSortedSteps, showOnlyErrors, showOnlyPartial, sankhyaRows.length, validationByPanelKey]);

  const compareValues = (a: string | number, b: string | number) => {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
  };

  const compareOpDateOrder = (a: OPStep, b: OPStep) => {
    const opCompare = a.op.localeCompare(b.op, undefined, { numeric: true, sensitivity: 'base' });
    if (opCompare !== 0) return opCompare;

    const dateCompare = a.usedDate.localeCompare(b.usedDate);
    if (dateCompare !== 0) return dateCompare;

    const groupCompare = getSectorGroupOrder(a.stepName) - getSectorGroupOrder(b.stepName);
    if (groupCompare !== 0) return groupCompare;

    const sectorOrderCompare = getSectorOrderInsideGroup(a.stepName) - getSectorOrderInsideGroup(b.stepName);
    if (sectorOrderCompare !== 0) return sectorOrderCompare;

    const qtdCompare = normalizeQty(a.qtd_mf) - normalizeQty(b.qtd_mf);
    if (qtdCompare !== 0) return qtdCompare;

    return a.stepName.localeCompare(b.stepName, undefined, { numeric: true, sensitivity: 'base' }) || a.linha.localeCompare(b.linha, undefined, { numeric: true, sensitivity: 'base' });
  };

  const getSortValue = (step: OPStep, key: SortKey): string | number => {
    if (key === 'op') return step.op;
    if (key === 'usedDate') return step.usedDate;
    if (key === 'qtd_mf') return normalizeQty(step.qtd_mf);
    if (key === 'stepName') return step.stepName;
    if (key === 'linha') return step.linha || '';
    if (key === 'status') return getMainValidationInfo(step)?.status || 'Sem validação';
    return '';
  };

  const displayedSteps = useMemo(() => {
    if (!sortConfig) return baseDisplayedSteps;

    return [...baseDisplayedSteps].sort((a, b) => {
      if (sortConfig.key === 'opDate') return compareOpDateOrder(a, b);

      const primary = compareValues(getSortValue(a, sortConfig.key), getSortValue(b, sortConfig.key));
      const direction = sortConfig.direction === 'asc' ? 1 : -1;
      if (primary !== 0) return primary * direction;
      return a.op.localeCompare(b.op, undefined, { numeric: true }) || a.usedDate.localeCompare(b.usedDate) || a.stepName.localeCompare(b.stepName);
    });
  }, [baseDisplayedSteps, sortConfig, validationByPanelKey, sankhyaRows.length]);

  const handleExportProgramacao = () => {
    setErrorInfo(null);
    try {
      // displayedSteps já reúne os filtros, a ordenação e as datas manuais exibidas no painel.
      const dataRows = buildProgramacaoExportRows(displayedSteps, rawOPs, opStatusDetails);
      const sheetRows = [
        [...PROGRAMACAO_EXPORT_HEADERS],
        ...dataRows.map(([serie, potencia, op, referencia, linha, cliente, isoDate, setor]) => {
          const [year, month, day] = isoDate.split('-').map(Number);
          return [serie, potencia, op, referencia, linha, cliente, new Date(year, month - 1, day), setor];
        }),
      ];
      const worksheet = XLSX.utils.aoa_to_sheet(sheetRows, { cellDates: true });
      for (let index = 2; index <= sheetRows.length; index++) {
        const dateCell = worksheet[`G${index}`];
        if (dateCell) dateCell.z = 'dd/mm/yyyy';
      }
      worksheet['!cols'] = [
        { wch: 16 }, { wch: 13 }, { wch: 14 }, { wch: 24 },
        { wch: 12 }, { wch: 36 }, { wch: 17 }, { wch: 24 },
      ];
      worksheet['!autofilter'] = { ref: `A1:H${sheetRows.length}` };
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Programação');
      XLSX.writeFile(workbook, `Programacao_ITAM_${new Date().toISOString().slice(0, 10)}.xlsx`, { bookType: 'xlsx', cellDates: true });
    } catch (error) {
      setErrorInfo(error instanceof Error ? error.message : 'Não foi possível exportar a programação.');
    }
  };

  const handleSort = (key: SortKey) => {
    setSortConfig(current => {
      if (!current || current.key !== key) return { key, direction: 'asc' };
      if (current.direction === 'asc') return { key, direction: 'desc' };
      return null;
    });
  };

  const handleAutoOpDateSort = () => {
    setSortConfig({ key: 'opDate', direction: 'asc' });
  };

  const isAutoOpDateSortActive = sortConfig?.key === 'opDate';

  const getSortIndicator = (key: SortKey) => {
    if (!sortConfig || sortConfig.key !== key) return '↕';
    return sortConfig.direction === 'asc' ? '↑' : '↓';
  };

  const renderSortableHeader = (label: string, key: SortKey, className = '') => (
    <th className={`font-bold ${className}`}>
      <button
        type="button"
        onClick={() => handleSort(key)}
        className="tab-button flex items-center gap-2 rounded-md text-left transition-colors hover:text-brand-accent"
        title={`Ordenar por ${label}`}
      >
        <span>{label}</span>
        <span className="text-sm text-brand-accent/80">{getSortIndicator(key)}</span>
      </button>
    </th>
  );

  
  const incorrectRows = useMemo(() => validationResults.filter(item => item.status === 'Extra' && (!filters.op || item.op.includes(filters.op)) && (!filters.dateStart || (item.dataSistema || '') >= filters.dateStart) && (!filters.dateEnd || (item.dataSistema || '') <= filters.dateEnd) && (!filters.sector || normalizeSectorName(item.setor) === normalizeSectorName(filters.sector)) && (!filters.linha || (item.linhaSistema || '').split(' / ').includes(filters.linha)) && (!filters.opStatus || opStatuses[normalizeOp(item.op)] === filters.opStatus)), [validationResults, filters, opStatuses]);
  const exportIncorrectRows = () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(incorrectRows.map(item => ({
      OP: item.op, Data: formatToBRLDate(item.dataSistema || ''), Setor: item.setor, Linha: item.linhaSistema || '',
      'Qtd. Base': item.qtdPainel || 0, 'Qtd. Sankhya': item.qtdSistema || 0, 'Qtd. Indevida': Math.max(0, (item.qtdSistema || 0) - (item.qtdPainel || 0)), Observação: item.observacao
    }))), 'Programado incorreto');
    XLSX.writeFile(wb, 'Programado_incorreto_Sankhya.xlsx');
  };

  const dashboardStats = useMemo(() => {
    const grouped = new Map<string, DashboardGroupStats>();

    displayedSteps.forEach(step => {
      const group = getSectorGroupLabel(step.stepName);
      const validationInfo = getMainValidationInfo(step);
      const bucket = getDashboardBucket(validationInfo?.status ?? 'Sem validação');

      if (!grouped.has(group)) {
        grouped.set(group, createEmptyDashboardStats());
      }

      grouped.get(group)![bucket] += 1;
    });

    incorrectRows.forEach(item => {
      const group = getSectorGroupLabel(item.setor);
      if (!grouped.has(group)) grouped.set(group, createEmptyDashboardStats());
      grouped.get(group)!.divergente += 1;
    });
    return Array.from(grouped.entries()).map(([group, stats]) => ({ group, stats }));
  }, [displayedSteps, validationResults, sankhyaRows.length, incorrectRows]);

const rowVisualInfo = useMemo(() => {
    const groupSequence = new Map<string, number>();
    const firstRowByGroup = new Map<string, string>();
    const info = new Map<string, { isFirstInGroup: boolean; toneClass: string }>();

    displayedSteps.forEach(step => {
      const groupKey = getGroupedStepKey(step);
      const rowKey = getRowKey(step);

      if (!groupSequence.has(groupKey)) {
        groupSequence.set(groupKey, groupSequence.size);
        firstRowByGroup.set(groupKey, rowKey);
      }

      const groupIndex = groupSequence.get(groupKey) || 0;
       info.set(rowKey, {
         isFirstInGroup: firstRowByGroup.get(groupKey) === rowKey,
         toneClass: groupIndex % 2 === 0 ? 'bg-brand-card/40' : 'bg-brand-panel/65'
       });
    });

    return info;
  }, [displayedSteps]);

  const totalOpsUnique = new Set(displayedSteps.map(s => s.op)).size;
  const totalSectors = new Set(displayedSteps.map(s => s.stepName)).size;
  const totalDates = new Set(displayedSteps.map(s => s.usedDate)).size;
  const activeFilterCount = Object.values(filters).filter(Boolean).length;

  return (
    <div className="app-shell flex h-dvh min-h-[520px] w-full flex-col overflow-hidden font-sans">
      <header className="relative z-10 shrink-0 border-b border-brand-border bg-brand-panel/95 px-3 py-2 backdrop-blur sm:px-4">
        <span className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-accent/70 to-transparent" />
        <div className="mx-auto flex w-full max-w-[1920px] flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-brand-accent/25 bg-brand-accent/10 text-brand-accent">
              <Factory className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-[0.3em] text-brand-muted">ITAM / PCP</p>
              <h1 className="truncate text-base font-bold tracking-tight text-white sm:text-lg">
                Programação de <span className="text-brand-accent">Produção</span>
              </h1>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
          <input 
            type="file" 
            accept=".xlsx,.xls" 
            className="hidden" 
            ref={fileInputRef} 
            onChange={handleFileUpload}
          />
          <button 
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="ui-button ui-button-secondary"
          >
            <Upload className="h-4 w-4 text-brand-accent" /> Importar Excel
          </button>
          <input type="file" accept=".xlsx,.xls" className="hidden" ref={directFileInputRef} onChange={handleDirectFileUpload} />
          <button type="button" onClick={() => directFileInputRef.current?.click()} className="ui-button ui-button-secondary" title="Importar Data, Setor, OP, Linha e Programado sem recalcular">
            <Upload className="h-4 w-4 text-brand-accent" /> Importar Programação Pronta
          </button>
          <input type="file" accept=".xlsx,.xls" className="hidden" ref={opStatusFileInputRef} onChange={handleOpStatusUpload} />
          <button type="button" onClick={() => opStatusFileInputRef.current?.click()} className="ui-button ui-button-secondary" title="Importar relatório de status das OPs">
            <FileSpreadsheet className="h-4 w-4 text-brand-accent" /> Status das OPs
          </button>
          <button 
            type="button"
            onClick={() => setIsCalendarOpen(true)}
            className="ui-button ui-button-secondary"
          >
            <CalendarIcon className="h-4 w-4 text-brand-accent" /> Calendário
          </button>
          <button
            type="button"
            onClick={() => { setOptionalStepsDraft(optionalStepsConfig); setIsOptionalStepsOpen(true); }}
            className="ui-button ui-button-secondary"
          >
            <SlidersHorizontal className="h-4 w-4 text-brand-accent" /> Etapas opcionais
          </button>
          <button 
            type="button"
            onClick={openValidationModal}
            className="ui-button ui-button-secondary"
          >
            <FileCheck2 className="h-4 w-4 text-brand-accent" /> Validar
          </button>
          <button 
            type="button"
            onClick={handleOpenTestModal}
            className="ui-button ui-button-secondary"
          >
            <FlaskConical className="h-4 w-4 text-brand-accent" /> Simular
          </button>
          <button 
            type="button"
            onClick={handleGenerate}
            disabled={isDirectProgramming}
            title={isDirectProgramming ? 'As datas da programação pronta não são recalculadas' : undefined}
            className="ui-button ui-button-primary col-span-2 sm:col-span-1"
          >
            <Zap className="h-4 w-4" /> Gerar Programação
          </button>
        </div>
        </div>
      </header>

      {isDirectProgramming && (
        <div role="status" className="border-b border-brand-border bg-brand-surface px-4 py-2 text-xs text-brand-soft">
          {directImportFeedback || 'Programação pronta importada • datas do Excel preservadas. Clique na data para ajustá-la.'}
        </div>
      )}

      {opStatusImportFeedback && (
        <div
          role={opStatusImportFeedback.kind === 'error' ? 'alert' : 'status'}
          className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-4 py-3 text-sm ${
            opStatusImportFeedback.kind === 'success'
              ? 'border-brand-accent/30 bg-brand-accent/10 text-green-200'
              : 'border-red-400/30 bg-red-400/10 text-red-200'
          }`}
        >
          <div className="flex min-w-0 items-start gap-2.5">
            {opStatusImportFeedback.kind === 'success'
              ? <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              : <X className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />}
            <div className="min-w-0">
              <p className="font-bold">{opStatusImportFeedback.kind === 'success' ? 'Importação de status concluída' : 'Importação de status não concluída'}</p>
              <p className="mt-0.5 break-words text-xs">{opStatusImportFeedback.fileName} — {opStatusImportFeedback.message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpStatusImportFeedback(null)}
            className="ui-icon-button h-7 w-7 shrink-0"
            aria-label="Fechar resultado da importação"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="grid shrink-0 grid-cols-2 gap-px border-b border-brand-border bg-brand-border lg:grid-cols-4">
        {activeTab === 'nucleoTri' ? (
          <>
            <StatCard label="OPs Núcleo TRI" value={new Set(nucleoTriEntries.map(row => row.op)).size || '-'} accent />
            <StatCard label="Datas Programadas" value={new Set(nucleoTriEntries.map(row => row.data)).size || '-'} />
            <StatCard label="Registros" value={nucleoTriEntries.length || '-'} />
            <StatCard label="Quantidade Total" value={nucleoTriEntries.reduce((total, entry) => total + entry.quantidade, 0)} />
          </>
        ) : (
          <>
            <StatCard label="Total de OPs" value={totalOpsUnique || '-'} accent />
            <StatCard label="Etapas Programadas" value={displayedSteps.length || '-'} />
            <StatCard label="Setores Ativos" value={totalSectors} />
            <StatCard label="Datas do Ciclo" value={totalDates || '-'} />
          </>
        )}
      </div>

      <main className="flex min-h-0 flex-1 overflow-hidden">
        {activeTab === 'nucleoTri' && (
          <aside className="hidden w-[224px] shrink-0 flex-col gap-5 overflow-y-auto border-r border-brand-border bg-brand-panel/45 p-3 lg:flex" aria-label="Filtros Núcleo TRI">
            <div className="flex items-center justify-between">
              <h3 className="text-[10px] font-bold uppercase tracking-[0.2em] text-brand-muted"><span className="mr-2 text-brand-accent">●</span>Filtros</h3>
              <button type="button" className="text-[10px] font-semibold tracking-wide text-brand-soft hover:text-brand-accent" onClick={() => { setNucleoTriOpFilter(''); setNucleoTriDateStart(''); setNucleoTriDateEnd(''); setNucleoTriOnlyMultipleDates(false); }}>Limpar</button>
            </div>
            <div className="rounded-xl border border-brand-border bg-brand-bg/40 p-3">
              <p className="mb-3 text-xs font-semibold text-white">Data Programada</p>
              <label className="mb-3 flex flex-col gap-2 text-[10px] font-semibold uppercase tracking-widest text-brand-muted">De
                <input type="date" value={nucleoTriDateStart} onChange={e => setNucleoTriDateStart(e.target.value)} className="w-full rounded-lg border border-brand-border bg-brand-card px-2 py-2 text-xs font-medium tracking-normal text-white outline-none focus:border-brand-accent" />
              </label>
              <label className="flex flex-col gap-2 text-[10px] font-semibold uppercase tracking-widest text-brand-muted">Até
                <input type="date" value={nucleoTriDateEnd} onChange={e => setNucleoTriDateEnd(e.target.value)} className="w-full rounded-lg border border-brand-border bg-brand-card px-2 py-2 text-xs font-medium tracking-normal text-white outline-none focus:border-brand-accent" />
              </label>
            </div>
            <label className="flex flex-col gap-2 text-xs font-semibold text-white">Buscar OP
              <input value={nucleoTriOpFilter} onChange={e => setNucleoTriOpFilter(e.target.value)} placeholder="Digite a OP" className="w-full rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-normal text-white outline-none focus:border-brand-accent" />
            </label>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-brand-border bg-brand-card p-3 text-xs font-semibold text-white">
              <input type="checkbox" checked={nucleoTriOnlyMultipleDates} onChange={e => setNucleoTriOnlyMultipleDates(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
              OPs em mais de um dia
            </label>
            <p className="text-[11px] text-brand-muted">{nucleoTriMultipleOps} OP(s) com duas ou mais datas no arquivo importado.</p>
          </aside>
        )}
        {activeTab !== 'nucleoTri' && <aside className="hidden w-[224px] shrink-0 flex-col overflow-y-auto border-r border-brand-border bg-brand-panel/45 p-3 lg:flex">
          <FilterBar 
            filters={filters} 
            setFilters={setFilters} 
            sectors={sectorFilterOptions} 
            opStatusOptions={opStatusOptions}
          />
        </aside>}

        <section className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand-border bg-brand-panel/55 px-3 py-2 sm:px-4">
            <div role="tablist" aria-label="Visualização da programação" className="flex flex-wrap items-center gap-1 rounded-xl border border-brand-border bg-brand-panel p-1">
              <button type="button" role="tab" aria-selected={activeTab === 'programacao'} onClick={() => setActiveTab('programacao')} className={`tab-button flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === 'programacao' ? 'bg-brand-accent text-black' : 'text-brand-soft hover:bg-brand-surface hover:text-white'}`}>
                <List className="h-4 w-4" /> Programação
              </button>
              <button type="button" role="tab" aria-selected={activeTab === 'dashboard'} onClick={() => setActiveTab('dashboard')} className={`tab-button flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === 'dashboard' ? 'bg-brand-accent text-black' : 'text-brand-soft hover:bg-brand-surface hover:text-white'}`}>
                <BarChart3 className="h-4 w-4" /> Dashboard
              </button>
              <button type="button" role="tab" aria-selected={activeTab === 'validarSerie'} onClick={() => setActiveTab('validarSerie')} className={`tab-button flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === 'validarSerie' ? 'bg-brand-accent text-black' : 'text-brand-soft hover:bg-brand-surface hover:text-white'}`}>
                <FileCheck2 className="h-4 w-4" /> Validar Série
              </button>
              <button type="button" role="tab" aria-selected={activeTab === 'nucleoTri'} onClick={() => setActiveTab('nucleoTri')} className={`tab-button flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === 'nucleoTri' ? 'bg-brand-accent text-black' : 'text-brand-soft hover:bg-brand-surface hover:text-white'}`}>
                <Factory className="h-4 w-4" /> Núcleo TRI
              </button>
              <button type="button" role="tab" aria-selected={activeTab === 'incorreto'} onClick={() => setActiveTab('incorreto')} className={`tab-button flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${activeTab === 'incorreto' ? 'bg-brand-accent text-black' : 'text-brand-soft hover:bg-brand-surface hover:text-white'}`}>
                Programado incorreto (Sankhya)
                <span className="rounded-full bg-red-500/20 px-2 py-0.5 text-red-300">{validationResults.filter(item => item.status === 'Extra').length}</span>
              </button>
            </div>

            <button
              type="button"
              className="ui-button ui-button-secondary lg:hidden"
              onClick={() => setIsMobileFiltersOpen(current => !current)}
              aria-controls="mobile-filters"
              aria-expanded={isMobileFiltersOpen}
            >
              <SlidersHorizontal className="h-4 w-4 text-brand-accent" />
              Filtros
              {(activeTab === 'nucleoTri' ? nucleoTriFilterCount : activeFilterCount) > 0 && <span className="rounded-full bg-brand-accent px-1.5 py-0.5 text-[10px] font-bold text-black">{activeTab === 'nucleoTri' ? nucleoTriFilterCount : activeFilterCount}</span>}
            </button>
          </div>

          {isMobileFiltersOpen && activeTab === 'nucleoTri' && (
            <aside id="mobile-filters" className="max-h-[55vh] shrink-0 space-y-3 overflow-y-auto border-b border-brand-border bg-brand-card p-4 lg:hidden" aria-label="Filtros Núcleo TRI">
              <div className="flex justify-between"><strong className="text-xs">Filtros Núcleo TRI</strong><button type="button" className="text-xs text-brand-accent" onClick={() => { setNucleoTriOpFilter(''); setNucleoTriDateStart(''); setNucleoTriDateEnd(''); setNucleoTriOnlyMultipleDates(false); }}>Limpar</button></div>
              <label className="flex flex-col gap-1 text-xs text-brand-muted">Buscar OP<input value={nucleoTriOpFilter} onChange={e => setNucleoTriOpFilter(e.target.value)} placeholder="Digite a OP" className="rounded-lg border border-brand-border bg-brand-panel px-3 py-2 text-white" /></label>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1 text-xs text-brand-muted">De<input type="date" value={nucleoTriDateStart} onChange={e => setNucleoTriDateStart(e.target.value)} className="min-w-0 rounded-lg border border-brand-border bg-brand-panel px-2 py-2 text-white" /></label>
                <label className="flex flex-col gap-1 text-xs text-brand-muted">Até<input type="date" value={nucleoTriDateEnd} onChange={e => setNucleoTriDateEnd(e.target.value)} className="min-w-0 rounded-lg border border-brand-border bg-brand-panel px-2 py-2 text-white" /></label>
              </div>
              <label className="flex items-center gap-2 text-xs text-white"><input type="checkbox" checked={nucleoTriOnlyMultipleDates} onChange={e => setNucleoTriOnlyMultipleDates(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />OPs em mais de um dia</label>
            </aside>
          )}

          {isMobileFiltersOpen && activeTab !== 'nucleoTri' && (
            <aside id="mobile-filters" className="max-h-[55vh] shrink-0 overflow-y-auto border-b border-brand-border bg-brand-card p-4 lg:hidden">
              <FilterBar filters={filters} setFilters={setFilters} sectors={sectorFilterOptions} opStatusOptions={opStatusOptions} />
            </aside>
          )}

          {activeTab === 'nucleoTri' && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-brand-border px-3 py-2 sm:px-4">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-brand-muted">Agenda de produção · Núcleo TRI</p>
                <p className="mt-1 text-xs text-brand-soft">{filteredNucleoTri.length} registro(s) exibido(s) de {nucleoTriEntries.length}{nucleoTriFilterCount > 0 && ` / ${nucleoTriFilterCount} filtro(s) ativo(s)`}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-brand-soft" title="Mostrar só divergências da validação Núcleo TRI">
                  <input type="checkbox" checked={nucleoTriOnlyErrors} onChange={e => setNucleoTriOnlyErrors(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" /> Exibir erros
                </label>
                <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-brand-soft">
                  <input type="checkbox" checked={nucleoTriOnlyPartial} onChange={e => setNucleoTriOnlyPartial(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" /> Programado parcial
                </label>
                <button type="button" className={`ui-button ${nucleoTriSortConfig.key === 'opDate' ? 'ui-button-primary' : 'ui-button-secondary'}`}
                  onClick={() => setNucleoTriSortConfig({ key: 'opDate', direction: 'asc' })}
                  title="Agrupar os registros da mesma OP e ordenar suas datas do dia mais antigo ao mais recente, sem alterar o Excel">
                  <ArrowUpDown className={`h-4 w-4 ${nucleoTriSortConfig.key === 'opDate' ? '' : 'text-brand-accent'}`} /> Ordem OP/Data
                </button>
                <span className="rounded-lg border border-brand-border/70 bg-brand-panel px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.13em] text-brand-muted">{nucleoTriDateStart || nucleoTriDateEnd ? `${nucleoTriDateStart ? formatToBRLDate(nucleoTriDateStart) : 'Início'} até ${nucleoTriDateEnd ? formatToBRLDate(nucleoTriDateEnd) : 'Fim'}` : 'Todas as datas'}</span>
              </div>
            </div>
          )}
          {activeTab !== 'nucleoTri' && activeTab !== 'incorreto' && <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-brand-border px-3 py-2 sm:px-4">
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-brand-muted">Agenda de produção</p>
              <p className="mt-1 text-xs text-brand-soft">
                {displayedSteps.length} etapa(s) exibida(s)
                {activeFilterCount > 0 && ` / ${activeFilterCount} filtro(s) ativo(s)`}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {sankhyaRows.length > 0 && (
                <>
                  <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-white">
                    <input type="checkbox" checked={showOnlyErrors} onChange={(e) => setShowOnlyErrors(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
                    Exibir erros
                  </label>
                  <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-white">
                    <input type="checkbox" checked={showOnlyPartial} onChange={(e) => setShowOnlyPartial(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
                    Programado parcial
                  </label>
                </>
              )}
              {activeTab === 'programacao' && (
                <button
                  type="button"
                  onClick={handleExportProgramacao}
                  disabled={displayedSteps.length === 0}
                  className="ui-button ui-button-secondary disabled:cursor-not-allowed disabled:opacity-40"
                  title="Exportar para Excel somente os registros exibidos pelos filtros aplicados"
                >
                  <FileDown className="h-4 w-4 text-brand-accent" /> Exportar Excel
                </button>
              )}
              <button
                type="button"
                onClick={handleAutoOpDateSort}
                className={`ui-button ${isAutoOpDateSortActive ? 'ui-button-primary' : 'ui-button-secondary'}`}
                title="Ordenar automaticamente por OP e data crescente, sem alterar os dados da programação"
              >
                <ArrowUpDown className={`h-4 w-4 ${isAutoOpDateSortActive ? '' : 'text-brand-accent'}`} />
                Ordem OP/Data
              </button>
              <span className="rounded-lg border border-brand-border/70 bg-brand-panel px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.13em] text-brand-muted">{filters.dateStart || filters.dateEnd ? `${filters.dateStart ? formatToBRLDate(filters.dateStart) : 'Início'} até ${filters.dateEnd ? formatToBRLDate(filters.dateEnd) : 'Fim'}` : 'Todas as datas'}</span>
            </div>
          </div>}

          <div className="min-h-0 flex-1 overflow-hidden">

            {activeTab === 'nucleoTri' ? (
              <div className="flex h-full flex-col overflow-hidden">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-brand-border bg-brand-panel/35 p-4 sm:p-5">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-brand-muted">Programação independente</p>
                    <h2 className="mt-1 text-base font-bold text-white">Núcleo TRI</h2>
                    <p className="mt-1 max-w-2xl text-xs leading-relaxed text-brand-soft">As datas são lidas diretamente do cabeçalho (linha 3) da aba Núcleo Trifásico. Somente células com quantidade positiva e OP preenchida são programadas. Não há antecipação nem ajuste para dias úteis.</p>
                    {nucleoTriSource && <p className="mt-2 text-[11px] font-semibold text-brand-accent">Arquivo: {nucleoTriSource}</p>}
                    {nucleoTriIgnored > 0 && <p className="mt-1 text-[11px] text-amber-300">{nucleoTriIgnored} linha(s) com quantidade foram ignoradas por não possuírem OP. Nenhuma OP foi presumida.</p>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <input type="file" accept=".xls,.xlsx" className="hidden" ref={nucleoTriFileInputRef} onChange={handleNucleoTriUpload} />
                    <button type="button" className="ui-button ui-button-secondary" onClick={() => { setIsNucleoTriValidationOpen(true); setErrorInfo(null); }}>
                      <FileCheck2 className="h-4 w-4 text-brand-accent" /> Validar Núcleo TRI
                    </button>
                    <button type="button" className="ui-button ui-button-primary" onClick={() => nucleoTriFileInputRef.current?.click()}>
                      <Upload className="h-4 w-4" /> Importar Núcleo TRI
                    </button>
                    {nucleoTriEntries.length > 0 && <button type="button" className="ui-button ui-button-secondary" onClick={() => { if (window.confirm('Excluir somente a programação importada de Núcleo TRI?')) { setNucleoTriEntries([]); setNucleoTriSource(''); setNucleoTriIgnored(0); } }}>Limpar</button>}
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-hidden p-3 sm:p-4">
                  {nucleoTriEntries.length === 0 ? (
                    <EmptyState icon={FileSpreadsheet} title="Nenhuma programação Núcleo TRI importada" description="Importe o Excel .xls ou .xlsx com o cabeçalho na linha 3, coluna OP e datas nas demais colunas." />
                  ) : filteredNucleoTri.length === 0 ? (
                    <EmptyState icon={Inbox} title="Nenhum resultado" description="Ajuste o filtro de OP ou o período selecionado." />
                  ) : (
                    <div className="panel-shadow h-full overflow-auto rounded-2xl border border-brand-border bg-brand-card/60">
                      <table className="programacao-table border-collapse">
                        <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                          <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                            {renderNucleoTriHeader('OP', 'op', 'w-[19%]')}
                            {renderNucleoTriHeader('Data Programada', 'data', 'w-[24%]')}
                            {renderNucleoTriHeader('QTD', 'quantidade', 'w-[11%]')}
                            {renderNucleoTriHeader('Modelo', 'modelo', 'w-[22%]')}
                            {renderNucleoTriHeader('Cliente', 'cliente', 'w-[16%]')}
                            {renderNucleoTriHeader('Status', 'status', 'w-[16%]')}
                          </tr>
                        </thead>
                        <tbody>
                          {filteredNucleoTri.map((entry, index) => {
                            const rowKey = `NUCLEO_TRI|${entry.op}|${entry.data}`;
                            const formattedDate = formatToBRLDate(entry.data);
                            const distinctDates = nucleoTriDatesByOp.get(entry.op)?.size ?? 0;
                            const nucleoStatus = nucleoTriValidationByKey.get(`${entry.op}|${entry.data}`);
                            const isOpDateSort = nucleoTriSortConfig.key === 'opDate';
                            const { isFirstInOpGroup, toneClass } = nucleoTriGroupStyles[index];
                            const rowBg = isOpDateSort ? toneClass : index % 2 === 0 ? 'bg-brand-card/40' : 'bg-brand-panel/65';
                            return (
                              <tr key={rowKey} className={`border-b border-brand-border/70 border-l-[3px] border-r-[3px] transition-colors ${copiedRowKey === rowKey
                                ? 'border-l-brand-accent border-r-brand-accent bg-brand-accent/12 shadow-[inset_0_0_0_1px_rgba(0,238,118,0.28)]'
                                : `${rowBg} ${isOpDateSort && isFirstInOpGroup ? 'border-l-brand-accent' : 'border-l-transparent'} border-r-transparent hover:border-l-brand-accent hover:bg-brand-surface/75`
                              }`}>
                                <td>
                                  <div className="flex items-center gap-2">
                                    <span className="font-mono text-sm font-bold text-brand-accent">{entry.op}</span>
                                    {distinctDates > 1 && <span className="rounded-full border border-brand-border bg-brand-surface px-2 py-0.5 text-[10px] font-bold text-brand-soft" title={`OP programada em ${distinctDates} datas distintas`}>{distinctDates}x</span>}
                                    <button type="button" className="ui-icon-button h-8 w-8" onClick={() => copyValue(entry.op, 'OP', rowKey)} title="Copiar OP" aria-label={`Copiar OP ${entry.op}`}>
                                      {copiedValue === `OP:${entry.op}` ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                                    </button>
                                  </div>
                                </td>
                                <td>
                                  <div className="flex items-center gap-2">
                                    <span className="rounded-lg border border-brand-accent/25 bg-brand-accent/10 px-3 py-1.5 font-mono text-sm font-bold text-white">{formattedDate}</span>
                                    <button type="button" className="ui-icon-button h-8 w-8" onClick={() => copyValue(formattedDate, 'DATA', rowKey)} title="Copiar Data" aria-label={`Copiar data ${formattedDate}`}>
                                      {copiedValue === `DATA:${formattedDate}` ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                                    </button>
                                  </div>
                                </td>
                                <td><span className="font-mono text-sm font-bold text-white">{entry.quantidade}</span></td>
                                <td><span className="text-xs font-medium text-brand-soft">{entry.modelo || '-'}</span></td>
                                <td><span className="text-xs font-medium text-brand-soft">{entry.cliente || '-'}</span></td>
                                <td>
                                  {nucleoStatus ? <button type="button" title={nucleoStatus.observacao} onClick={() => setIsNucleoTriValidationOpen(true)}><StatusBadge status={nucleoStatus.status} /></button> : <StatusBadge status="Sem validação" />}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            ) : activeTab === 'validarSerie' ? (

              <div className="flex h-full flex-col overflow-hidden">
                <div className="flex shrink-0 flex-col gap-4 border-b border-brand-border bg-brand-panel/35 p-4 sm:p-5">
                  <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
                    <div>
                      <p className="text-[10px] font-bold uppercase tracking-[0.24em] text-brand-muted">Validação de séries</p>
                      <p className="mt-1 max-w-3xl text-xs leading-relaxed text-brand-soft">
                        Importe o relatório com OP-Pai, Dt.Programada, Atividade/Descr.Atividade, Qtd.Programada, Série Inicial e Série Final. A validação confere a ordem Data/Série por OP + atividade + setor e mantém as regras de Tanque, Ferragem e Núcleo sem alterar a programação existente.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span className="inline-flex items-center gap-2 rounded-lg border border-brand-accent/30 bg-brand-accent/10 px-2.5 py-1.5 text-[11px] font-semibold text-brand-accent"><span className="h-1.5 w-1.5 rounded-full bg-current" />OK <span className="rounded-md bg-black/15 px-1.5 py-0.5 font-mono font-bold">{seriesValidationCounts.OK || 0}</span></span>
                      <span className="inline-flex items-center gap-2 rounded-lg border border-red-400/30 bg-red-400/10 px-2.5 py-1.5 text-[11px] font-semibold text-red-300"><span className="h-1.5 w-1.5 rounded-full bg-current" />Erro <span className="rounded-md bg-black/15 px-1.5 py-0.5 font-mono font-bold">{seriesValidationCounts.Erro || 0}</span></span>
                    </div>
                  </div>
                  <div className="rounded-xl border border-brand-border/80 bg-brand-card p-3">
                    <div className="mb-3">
                      <p className="text-xs font-bold text-white">O que deseja validar?</p>
                      <p className="mt-1 text-[11px] text-brand-muted">Selecione uma ou mais análises. Apenas as regras marcadas serão executadas.</p>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                      {[
                        ['ordem', 'Ordem das séries'],
                        ['tanque', 'Tanque'],
                        ['ferragem', 'Ferragem'],
                        ['nucleo', 'Núcleo'],
                      ].map(([key, label]) => (
                        <label key={key} className="flex cursor-pointer items-center gap-2 rounded-lg border border-brand-border bg-brand-panel px-3 py-2 text-xs font-semibold text-white">
                          <input
                            type="checkbox"
                            checked={seriesValidationSelection[key as keyof SeriesValidationSelection]}
                            onChange={() => toggleSeriesValidation(key as keyof SeriesValidationSelection)}
                            className="h-4 w-4 accent-[#00EE76]"
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-col gap-3 rounded-xl border border-brand-border/80 bg-brand-card p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                      <input type="file" accept=".xls,.xlsx" className="hidden" ref={seriesFileInputRef} onChange={handleSeriesFileUpload} />
                      <button
                        type="button"
                        onClick={() => {
                          if (!Object.values(seriesValidationSelection).some(Boolean)) {
                            setErrorInfo('Selecione pelo menos uma análise em “O que deseja validar?” antes de importar o arquivo.');
                            return;
                          }
                          seriesFileInputRef.current?.click();
                        }}
                        className="ui-button ui-button-primary"
                      >
                        <Upload className="h-4 w-4" />
                        Importar arquivo de séries
                      </button>
                      <span className="text-brand-muted text-xs">Linhas importadas: {seriesRows.length || 0}</span>
                    </div>
                    <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-panel px-3 py-2 text-xs font-semibold text-white">
                      <input type="checkbox" checked={showOnlySeriesErrors} onChange={(e) => setShowOnlySeriesErrors(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
                      Exibir somente erros
                    </label>
                  </div>
                </div>
                <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
                  <div className="panel-shadow h-full overflow-auto rounded-2xl border border-brand-border bg-brand-card/60">
                    {seriesValidationResults.length === 0 ? (
                      <EmptyState compact icon={FileCheck2} title="Nenhum arquivo validado" description="Importe o arquivo extraído do sistema para verificar se a menor data está com a menor série inicial e se as séries estão corretas nos grupos Tanque, Ferragem e Núcleo." />
                    ) : visibleSeriesValidationResults.length === 0 ? (
                      <EmptyState compact icon={Check} title="Nenhum erro encontrado" description="Todas as séries visíveis estão consistentes com as regras aplicadas." />
                    ) : (
                      <table className="min-w-[1180px] w-full border-collapse">
                        <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                          <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                            <th className="p-3 px-4 font-bold w-[110px]">Status</th>
                            <th className="p-3 px-4 font-bold w-[95px]">OP</th>
                            <th className="p-3 px-4 font-bold w-[120px]">Grupo</th>
                            <th className="p-3 px-4 font-bold w-[150px]">Série</th>
                            <th className="p-3 px-4 font-bold w-[80px]">QTD</th>
                            <th className="p-3 px-4 font-bold">Setores</th>
                            <th className="p-3 px-4 font-bold">Datas</th>
                            <th className="p-3 px-4 font-bold">Resultado</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleSeriesValidationResults.map((result, index) => (
                            <tr key={`${result.status}_${result.op}_${result.grupo}_${result.lote}_${index}`} className="border-b border-brand-border/70 transition-colors hover:bg-brand-surface/60">
                              <td className="p-3 px-4">
                                <span className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${result.status === 'OK' ? 'border-brand-accent/30 bg-brand-accent/10 text-brand-accent' : 'border-red-400/30 bg-red-400/10 text-red-300'}`}>
                                  <span className="h-1.5 w-1.5 rounded-full bg-current" />{result.status}
                                </span>
                              </td>
                              <td className="p-3 px-4 font-mono font-bold text-brand-accent">{result.op}</td>
                              <td className="p-3 px-4 text-sm font-semibold text-white">{result.grupo}</td>
                              <td className="p-3 px-4 font-mono text-white">{result.lote}</td>
                              <td className="p-3 px-4 font-mono text-white">{result.qtd ?? '-'}</td>
                              <td className="p-3 px-4 text-xs text-brand-soft">{result.setores}</td>
                              <td className="p-3 px-4 text-xs text-brand-muted">{result.datas}</td>
                              <td className="p-3 px-4 text-xs text-brand-muted">{result.observacao}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              </div>
            ) : activeTab === 'incorreto' ? (
              <div className="flex h-full flex-col overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-border bg-brand-panel/35 p-4">
                  <div>
                    <h2 className="text-sm font-bold text-white">Programado incorreto (Sankhya)</h2>
                    <p className="mt-1 text-xs text-brand-muted">Programações ausentes da base ou com quantidade excedente. {incorrectRows.length} ocorrência(s) • {incorrectRows.reduce((sum, item) => sum + Math.max(0, (item.qtdSistema || 0) - (item.qtdPainel || 0)), 0)} peça(s) indevidas.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="ui-button ui-button-secondary" onClick={openValidationModal}><FileCheck2 className="h-4 w-4" /> Validar Sankhya</button>
                    <button type="button" className="ui-button ui-button-secondary disabled:opacity-40" disabled={!incorrectRows.length} onClick={exportIncorrectRows}><FileDown className="h-4 w-4" /> Exportar Excel</button>
                  </div>
                </div>
                {incorrectRows.length === 0 ? (
                  <EmptyState icon={FileCheck2} title={sankhyaRows.length ? 'Nenhuma programação indevida nos filtros atuais' : 'Importe o relatório do Sankhya'} description={sankhyaRows.length ? 'Revise os filtros para conferir todos os registros.' : 'Use Validar Sankhya após importar a base de programação.'} />
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto p-3">
                    <table className="w-full min-w-[980px] border-collapse text-left text-xs">
                      <thead className="sticky top-0 bg-brand-panel text-brand-muted"><tr>{['OP','Data Sankhya','Setor','Linha','Qtd. base','Qtd. Sankhya','Qtd. indevida','Observação'].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead>
                      <tbody>{incorrectRows.map((item, index) => (
                        <tr key={index} className="border-b border-brand-border text-white">
                          <td className="p-3 font-mono text-brand-accent">{item.op} <button type="button" className="ui-icon-button" onClick={() => copyValue(item.op, 'OP', 'incorreto:' + index)} title="Copiar OP"><Copy className="h-4 w-4" /></button></td>
                          <td className="p-3">{formatToBRLDate(item.dataSistema || '')} <button type="button" className="ui-icon-button" onClick={() => copyValue(formatToBRLDate(item.dataSistema || ''), 'DATA', 'incorreto:' + index)} title="Copiar data"><Copy className="h-4 w-4" /></button></td>
                          <td className="p-3">{item.setor}</td><td className="p-3">{item.linhaSistema || '-'}</td>
                          <td className="p-3">{item.qtdPainel || 0}</td><td className="p-3">{item.qtdSistema || 0}</td>
                          <td className="p-3 font-bold text-red-300">{Math.max(0, (item.qtdSistema || 0) - (item.qtdPainel || 0))}</td><td className="p-3 text-brand-soft">{item.observacao}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </div>
            ) : activeTab === 'dashboard' ? (
              displayedSteps.length === 0 && incorrectRows.length === 0 ? (
                <EmptyState
                  icon={BarChart3}
                  title="Dashboard sem dados para exibir"
                  description={calculatedSteps.length === 0 ? 'Importe o arquivo e gere a programação para visualizar indicadores por setor.' : 'Ajuste os filtros para visualizar os indicadores disponíveis.'}
                />
              ) : (
                <div className="dashboard-table-scroll h-full overflow-auto p-3">
                  <div className="panel-shadow overflow-hidden rounded-2xl border border-brand-border bg-brand-card/70">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-border bg-brand-panel/80 px-4 py-3">
                      <div>
                        <h2 className="text-sm font-bold text-white">Resumo por setor</h2>
                        <p className="text-[11px] text-brand-muted">Visualização compacta com os mesmos status e filtros da programação.</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-3">
                        {DASHBOARD_BUCKETS.map(bucket => (
                          <div key={bucket.key} className="flex items-center gap-1.5 text-[11px] font-semibold text-brand-soft" title={bucket.description}>
                            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: bucket.color }} />
                            {bucket.label}
                          </div>
                        ))}
                      </div>
                    </div>

                    <table className="dashboard-summary-table w-full min-w-[1120px] border-collapse">
                      <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                        <tr className="text-left text-[10px] uppercase tracking-[0.16em] text-brand-muted">
                          <th className="px-4 py-3 font-bold">Setor</th>
                          <th className="px-4 py-3 text-right font-bold">Total</th>
                          {DASHBOARD_BUCKETS.map(bucket => (
                            <th key={bucket.key} className="px-4 py-3 text-right font-bold">{bucket.label}</th>
                          ))}
                          <th className="px-4 py-3 font-bold">Progresso</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dashboardStats.map(item => {
                          const total = Object.values(item.stats).reduce<number>((a, b) => a + Number(b), 0);
                          const conformePct = total ? (Number(item.stats.conforme) / total) * 100 : 0;

                          return (
                            <tr key={item.group} className="border-b border-brand-border/60 transition-colors hover:bg-brand-surface/55">
                              <td className="px-4 py-3">
                                <div className="flex min-w-0 items-center gap-3">
                                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-brand-accent/20 bg-brand-accent/10 text-brand-accent">
                                    <Factory className="h-4 w-4" />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="truncate text-sm font-bold text-white" title={item.group}>{item.group}</p>
                                    <p className="text-[10px] text-brand-muted">{total} registros analisados</p>
                                  </div>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-right font-mono text-base font-bold text-white">{total}</td>
                              {DASHBOARD_BUCKETS.map(bucket => {
                                const value = Number(item.stats[bucket.key]);
                                const pct = total ? (value / total) * 100 : 0;

                                return (
                                  <td key={bucket.key} className="px-4 py-3 text-right font-mono text-xs text-brand-soft">
                                    <span className="font-bold text-white">{value}</span>
                                    <span className="ml-1 text-brand-muted">({pct.toFixed(1).replace('.', ',')}%)</span>
                                  </td>
                                );
                              })}
                              <td className="px-4 py-3">
                                <div className="flex items-center gap-3">
                                  <div className="h-3 min-w-[180px] flex-1 overflow-hidden rounded-full bg-brand-surface shadow-inner">
                                    <div className="flex h-full w-full">
                                      {DASHBOARD_BUCKETS.map(bucket => {
                                        const value = Number(item.stats[bucket.key]);
                                        const pct = total ? (value / total) * 100 : 0;
                                        return value > 0 ? (
                                          <span
                                            key={bucket.key}
                                            className="h-full"
                                            style={{ width: `${pct}%`, backgroundColor: bucket.color }}
                                            title={`${bucket.label}: ${value} (${pct.toFixed(1).replace('.', ',')}%)`}
                                          />
                                        ) : null;
                                      })}
                                    </div>
                                  </div>
                                  <span className="w-14 text-right font-mono text-xs font-bold text-brand-soft">{conformePct.toFixed(0)}%</span>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )
            ) : displayedSteps.length === 0 ? (
              <EmptyState
                icon={rawOPs.length === 0 ? FileSpreadsheet : calculatedSteps.length === 0 ? CalendarIcon : SlidersHorizontal}
                title={isDirectProgramming ? 'Nenhuma etapa encontrada' : rawOPs.length === 0 ? 'Importe ordens para começar' : calculatedSteps.length === 0 ? 'Programação pronta para ser gerada' : 'Nenhuma etapa encontrada'}
                description={isDirectProgramming ? 'Revise os filtros aplicados ou a exibição de validações.' : rawOPs.length === 0 ? 'Importe um Excel com OP, linha, data de montagem final e quantidade.' : calculatedSteps.length === 0 ? 'Clique em Gerar Programação para calcular as etapas de produção.' : 'Revise os filtros aplicados ou a exibição de validações.'}
              />
            ) : (
              <div className="h-full p-3 sm:p-4">
                <div className="panel-shadow h-full overflow-auto rounded-2xl border border-brand-border bg-brand-card/60">
              <table className="programacao-table border-collapse" style={{ minWidth: '1400px' }}>
                {/* Colunas independentes: a soma das larguras é 100%, evitando a sobreposição dos dois status. */}
                <colgroup>
                  <col style={{ width: '16%' }} />
                  <col style={{ width: '18%' }} />
                  <col style={{ width: '7%' }} />
                  <col style={{ width: '24%' }} />
                  <col style={{ width: '8%' }} />
                  <col style={{ width: '13%' }} />
                  <col style={{ width: '14%' }} />
                </colgroup>
                <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                  <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                    {renderSortableHeader('OP', 'op')}
                    {renderSortableHeader('Data Programada', 'usedDate')}
                    {renderSortableHeader('QTD', 'qtd_mf')}
                    {renderSortableHeader('Setor', 'stepName')}
                    {renderSortableHeader('Linha', 'linha')}
                    <th className="font-bold">Status da OP</th>
                    {renderSortableHeader('Validação', 'status')}
                  </tr>
                </thead>
                <tbody>
                  {displayedSteps.map((step, index) => {
                    const rowKey = getRowKey(step);
                    const isRowCopied = copiedRowKey === rowKey;
                    const duplicateCount = duplicateOpCounts.get(step.op) || 0;
                    const isDuplicateOp = duplicateCount > 1;
                    const formattedDate = formatToBRLDate(step.usedDate);
                    const validationInfo = getMainValidationInfo(step);
                    const isCopiedOP = copiedValue === `OP:${step.op}`;
                    const isCopiedDATA = copiedValue === `DATA:${formattedDate}`;
                    const rowVisual = rowVisualInfo.get(rowKey);
                    const groupBgClass = rowVisual?.toneClass || 'bg-brand-bg';
                    const groupBorderClass = rowVisual?.isFirstInGroup ? 'border-l-brand-accent' : 'border-l-transparent';
                    return (
                      <tr 
                        key={`${step.id}_${step.data_mf}_${index}`}
                        className={`border-b border-brand-border/70 border-l-[3px] border-r-[3px] transition-colors ${
                          isRowCopied
                            ? 'border-l-brand-accent border-r-brand-accent bg-brand-accent/12 shadow-[inset_0_0_0_1px_rgba(0,238,118,0.28)]'
                            : `${groupBgClass} ${groupBorderClass} border-r-transparent hover:border-l-brand-accent hover:bg-brand-surface/75`
                        }`}
                      >
                        <td>
                          <div className="flex items-center gap-3">
                            <span className="font-mono text-sm font-bold text-brand-accent">{step.op}</span>
                            {isDuplicateOp && (
                              <span className="rounded-full border border-brand-border bg-brand-surface px-2 py-0.5 text-[10px] font-bold text-brand-soft" title="OP aparece em mais de uma linha">
                                {duplicateCount}x
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => copyValue(step.op, 'OP', rowKey)}
                              className="ui-icon-button h-8 w-8"
                              title="Copiar OP"
                              aria-label={`Copiar OP ${step.op}`}
                            >
                              {isCopiedOP ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                            </button>
                          </div>
                        </td>
                        <td>
                          <div className="flex items-center gap-3">
                            {isDirectProgramming ? (
                              <button type="button" tabIndex={-1} onClick={() => handleEditDirectDate(step)} title="Clique para editar a data" aria-label={`Editar data ${formattedDate}`} className="rounded-lg border border-brand-accent/25 bg-brand-accent/10 px-3 py-1.5 font-mono text-sm font-bold text-white hover:border-brand-accent">{formattedDate}</button>
                            ) : (
                              <span className="rounded-lg border border-brand-accent/25 bg-brand-accent/10 px-3 py-1.5 font-mono text-sm font-bold text-white">{formattedDate}</span>
                            )}
                            <button
                              type="button"
                              onClick={() => copyValue(formattedDate, 'DATA', rowKey)}
                              className="ui-icon-button h-8 w-8"
                              title="Copiar Data"
                              aria-label={`Copiar Data ${formattedDate}`}
                            >
                              {isCopiedDATA ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                            </button>
                          </div>
                        </td>
                        <td>
                          <span className="font-mono text-sm font-bold text-white">{step.qtd_mf}</span>
                        </td>
                        <td className="text-[13px] font-medium text-white">
                          <div className="flex flex-col gap-1">
                            <span>{step.stepName}</span>
                            {getSectorSankhyaCodes(step.stepName).length > 0 && (
                              <span className="text-[10px] font-bold tracking-wide text-brand-muted">
                                Cód. Sankhya: {getSectorSankhyaCodes(step.stepName).join(' / ')}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <span className="rounded-md border border-brand-border bg-brand-surface px-2 py-1 text-[11px] font-semibold text-brand-soft">{step.linha || '-'}</span>
                        </td>
                        <td>
                          <span className="rounded-md border border-brand-border bg-brand-surface px-2 py-1 text-[11px] font-semibold text-brand-soft">{opStatuses[normalizeOp(step.op)] || 'Não informado'}</span>
                        </td>
                        <td>
                          {validationInfo ? (
                            <StatusBadge status={validationInfo.status} title={validationInfo.observacao} />
                          ) : (
                            <StatusBadge status="Sem validação" />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
                </div>
              </div>
            )}
          </div>
        </section>
      </main>

      {isOptionalStepsOpen && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="optional-steps-title" className="panel-shadow w-full max-w-md overflow-hidden rounded-2xl border border-brand-border bg-brand-card">
            <div className="flex items-start justify-between gap-4 border-b border-brand-border px-5 py-4">
              <div>
                <h2 id="optional-steps-title" className="text-lg font-bold text-white">Etapas opcionais</h2>
                <p className="mt-1 text-xs text-brand-muted">Configuração global aplicada a todas as OPs.</p>
              </div>
              <button type="button" onClick={() => setIsOptionalStepsOpen(false)} className="ui-icon-button" aria-label="Fechar">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-5">
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-brand-border bg-brand-panel/50 p-4">
                <div>
                  <div className="text-sm font-semibold text-white">Programar Pintura Ferragem</div>
                  <div className="mt-1 text-xs text-brand-muted">Quando desativado, não aparece em nenhuma OP.</div>
                </div>
                <input
                  type="checkbox"
                  checked={optionalStepsDraft.pinturaFerragem}
                  onChange={e => setOptionalStepsDraft(current => ({ ...current, pinturaFerragem: e.target.checked }))}
                  className="h-5 w-5 accent-emerald-400"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-brand-border bg-brand-panel/50 p-4">
                <div>
                  <div className="text-sm font-semibold text-white">Programar Montagem Núcleo</div>
                  <div className="mt-1 text-xs text-brand-muted">Quando desativado, não aparece em nenhuma OP.</div>
                </div>
                <input
                  type="checkbox"
                  checked={optionalStepsDraft.montagemNucleo}
                  onChange={e => setOptionalStepsDraft(current => ({ ...current, montagemNucleo: e.target.checked }))}
                  className="h-5 w-5 accent-emerald-400"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-brand-border px-5 py-4">
              <button type="button" onClick={() => setIsOptionalStepsOpen(false)} className="ui-button ui-button-secondary">Cancelar</button>
              <button type="button" onClick={() => handleSaveOptionalSteps(optionalStepsDraft)} className="ui-button ui-button-primary">Salvar</button>
            </div>
          </div>
        </div>
      )}

      {/* Calendar Config Modal */}
      <CalendarModal 
        isOpen={isCalendarOpen} 
        onClose={() => setIsCalendarOpen(false)} 
        config={validDaysConfig}
        onSave={setValidDaysConfig}
      />
      

      {isNucleoTriValidationOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="nucleo-tri-validation-title" className="panel-shadow flex max-h-[92vh] w-full max-w-[1180px] flex-col overflow-hidden rounded-2xl border border-brand-border bg-brand-card">
            <div className="flex items-start justify-between gap-4 border-b border-brand-border px-4 py-4 sm:px-6">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand-accent/20 bg-brand-accent/10 text-brand-accent"><FileCheck2 className="h-5 w-5" /></span>
                <div>
                  <h2 id="nucleo-tri-validation-title" className="text-lg font-bold tracking-tight text-white">Validação Núcleo TRI</h2>
                  <p className="mt-1 text-xs text-brand-muted">Conferência independente contra o Sankhya: OP + data exata + setor + quantidade. Nenhuma data do Excel é recalculada.</p>
                </div>
              </div>
              <button type="button" className="ui-icon-button" aria-label="Fechar validação Núcleo TRI" onClick={() => setIsNucleoTriValidationOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            <div className="flex flex-col gap-3 border-b border-brand-border bg-brand-panel/35 p-4 sm:p-5">
              <div className="flex flex-wrap gap-2">
                {(['OK', 'Programado parcial', 'Não programado', 'Data divergente', 'Quantidade divergente', 'Duplicado', 'Extra'] as ValidationStatus[]).map(status => (
                  <span key={status}><StatusBadge status={status} count={nucleoTriValidationCounts[status] || 0} /></span>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-brand-border/80 bg-brand-card p-3">
                <label className="flex flex-col gap-1 text-xs font-semibold text-brand-soft">
                  <span>Atividade Sankhya para conferir</span>
                  <select value={nucleoTriSector} onChange={e => setNucleoTriSector(e.target.value as NucleoTriSector)} className="ui-field text-white">
                    <option value="Corte Núcleo">Corte Núcleo (2714 / 2471)</option>
                    <option value="Montagem Núcleo">Montagem Núcleo (2716 / 2473)</option>
                  </select>
                </label>
                <input type="file" accept=".xls,.xlsx" className="hidden" ref={nucleoTriValidationFileInputRef} onChange={handleNucleoTriValidationUpload} />
                <button type="button" className="ui-button ui-button-primary" onClick={() => nucleoTriValidationFileInputRef.current?.click()}><Upload className="h-4 w-4" /> Importar relatório do Sankhya</button>
                <span className="text-xs text-brand-muted">{nucleoTriSankhyaRows.length} linha(s) importada(s) · {nucleoTriSankhyaRows.filter(row => normalizeText(row.setor) === normalizeText(nucleoTriSector)).length} no setor selecionado</span>
                {nucleoTriSankhyaRows.length > 0 && !nucleoTriSankhyaRows.some(row => normalizeText(row.setor) === normalizeText(nucleoTriSector)) && (
                  <span className="w-full text-xs font-semibold text-amber-300">Atenção: nenhuma linha da atividade selecionada foi encontrada no relatório. Confirme o setor e a abrangência da exportação antes de interpretar os resultados.</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-brand-soft"><input type="checkbox" className="h-4 w-4 accent-[#00EE76]" checked={nucleoTriOnlyErrors} onChange={e => setNucleoTriOnlyErrors(e.target.checked)} /> Exibir erros</label>
                <label className="flex items-center gap-2 text-xs font-semibold text-brand-soft"><input type="checkbox" className="h-4 w-4 accent-[#00EE76]" checked={nucleoTriOnlyPartial} onChange={e => setNucleoTriOnlyPartial(e.target.checked)} /> Programado parcial</label>
                <span className="text-[11px] text-brand-muted">Extras: somente OPs presentes no Excel de Núcleo TRI, no setor selecionado.</span>
              </div>
            </div>
            <div className="min-h-[180px] flex-1 overflow-auto">
              {nucleoTriEntries.length === 0 ? (
                <EmptyState compact icon={FileSpreadsheet} title="Importe primeiro a programação Núcleo TRI" description="Carregue a programação na aba Núcleo TRI antes de conferir contra o Sankhya." />
              ) : nucleoTriSankhyaRows.length === 0 ? (
                <EmptyState compact icon={FileCheck2} title="Nenhuma validação executada" description="Importe o relatório do Sankhya para iniciar a conferência independente do Núcleo TRI." />
              ) : visibleNucleoTriValidation.length === 0 ? (
                <EmptyState compact icon={Check} title="Nenhum resultado neste filtro" description="Revise os filtros de erro e programação parcial." />
              ) : (
                <table className="min-w-[1050px] w-full border-collapse">
                  <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                    <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                      <th className="p-3 px-4 font-bold">Status</th><th className="p-3 px-4 font-bold">OP</th><th className="p-3 px-4 font-bold">Data Núcleo TRI</th><th className="p-3 px-4 font-bold">Data Sankhya</th><th className="p-3 px-4 font-bold">Setor</th><th className="p-3 px-4 font-bold">QTD Núcleo TRI</th><th className="p-3 px-4 font-bold">QTD Sankhya</th><th className="p-3 px-4 font-bold">Observação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleNucleoTriValidation.map((result, index) => (
                      <tr key={`${result.op}-${result.dataPainel || result.dataSistema}-${index}`} className="border-b border-brand-border/70 transition-colors hover:bg-brand-surface/60">
                        <td className="p-3 px-4"><StatusBadge status={result.status} /></td>
                        <td className="p-3 px-4 font-mono font-bold text-brand-accent">{result.op}</td>
                        <td className="p-3 px-4 font-mono text-white">{result.dataPainel ? formatToBRLDate(result.dataPainel) : '-'}</td>
                        <td className="p-3 px-4 font-mono text-white">{result.dataSistema ? formatToBRLDate(result.dataSistema) : '-'}</td>
                        <td className="p-3 px-4 text-xs text-brand-soft">{result.setor}</td>
                        <td className="p-3 px-4 font-mono text-white">{result.qtdPainel ?? '-'}</td>
                        <td className="p-3 px-4 font-mono text-white">{result.qtdSistema ?? '-'}</td>
                        <td className="p-3 px-4 text-xs text-brand-muted">{result.observacao}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {isValidationModalOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm sm:p-4">
          <div role="dialog" aria-modal="true" aria-labelledby="validation-modal-title" className="panel-shadow flex max-h-[92vh] w-full max-w-[1180px] flex-col overflow-hidden rounded-2xl border border-brand-border bg-brand-card">
            <div className="flex items-start justify-between gap-4 border-b border-brand-border px-4 py-4 sm:px-6">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand-accent/20 bg-brand-accent/10 text-brand-accent">
                  <FileCheck2 className="h-5 w-5" />
                </span>
                <div>
                  <h2 id="validation-modal-title" className="text-lg font-bold tracking-tight text-white">Validar programação</h2>
                  <p className="mt-1 text-xs text-brand-muted">Importe o relatório do Sankhya para comparar com a programação calculada pelo painel.</p>
                </div>
              </div>
              <button type="button" onClick={() => setIsValidationModalOpen(false)} className="ui-icon-button" aria-label="Fechar validação">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-col gap-4 border-b border-brand-border bg-brand-panel/35 p-4 sm:p-5">
              <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                <div className="flex flex-wrap gap-2">
                  <StatusBadge status="OK" count={validationCounts.OK || 0} />
                  <StatusBadge status="Programado parcial" count={validationCounts['Programado parcial'] || 0} />
                  <StatusBadge status="Não programado" count={validationCounts['Não programado'] || 0} />
                  <StatusBadge status="Data divergente" count={validationCounts['Data divergente'] || 0} />
                  <StatusBadge status="Quantidade divergente" count={validationCounts['Quantidade divergente'] || 0} />
                  <button type="button" onClick={() => { setIsValidationModalOpen(false); setActiveTab('incorreto'); }} className="rounded-lg border border-red-400/30 bg-red-400/10 px-3 py-1 text-xs font-semibold text-red-300">Programado incorreto: {validationCounts.Extra || 0}</button>
                  <StatusBadge status="Duplicado" count={validationCounts.Duplicado || 0} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-white">
                    <input type="checkbox" checked={showOnlyErrors} onChange={(e) => setShowOnlyErrors(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
                    Exibir erros
                  </label>
                  <label className="flex items-center gap-2 rounded-lg border border-brand-border bg-brand-card px-3 py-2 text-xs font-semibold text-white">
                    <input type="checkbox" checked={showOnlyPartial} onChange={(e) => setShowOnlyPartial(e.target.checked)} className="h-4 w-4 accent-[#00EE76]" />
                    Programado parcial
                  </label>
                </div>
              </div>
              <div className="flex flex-col gap-3 rounded-xl border border-brand-border/80 bg-brand-card p-3 sm:flex-row sm:items-center">
                <input type="file" accept=".xls,.xlsx" className="hidden" ref={validationFileInputRef} onChange={handleValidationFileUpload} />
                <button type="button" onClick={() => validationFileInputRef.current?.click()} className="ui-button ui-button-primary">
                  <Upload className="h-4 w-4" />
                  Importar relatório do Sankhya
                </button>
                <span className="text-brand-muted text-xs">Regra usada: OP + Data Programada + Setor + QTD. Linhas importadas: {sankhyaRows.length || 0}</span>
              </div>
            </div>
            <div className="min-h-[180px] flex-1 overflow-auto">
              {validationResults.length === 0 ? (
                <EmptyState compact icon={FileCheck2} title="Nenhuma validação executada" description="Importe o relatório do Sankhya para iniciar a conferência." />
              ) : visibleValidationResults.length === 0 ? (
                <EmptyState compact icon={Check} title="Nenhum item no filtro atual" description="Não há divergências visíveis com os filtros de validação selecionados." />
              ) : (
                <table className="min-w-[1050px] w-full border-collapse">
                  <thead className="sticky top-0 z-10 border-b border-brand-border bg-brand-panel">
                    <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                      <th className="p-3 px-4 font-bold w-[166px]">Status</th><th className="p-3 px-4 font-bold w-[100px]">OP</th><th className="p-3 px-4 font-bold w-[130px]">Data Painel</th><th className="p-3 px-4 font-bold w-[135px]">Data Sankhya</th><th className="p-3 px-4 font-bold">Setor</th><th className="p-3 px-4 font-bold w-[100px]">QTD Painel</th><th className="p-3 px-4 font-bold w-[115px]">QTD Sankhya</th><th className="p-3 px-4 font-bold">Observação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleValidationResults.map((result, index) => {
                      return (
                        <tr key={result.status + '_' + result.op + '_' + result.setor + '_' + index} className="border-b border-brand-border/70 transition-colors hover:bg-brand-surface/60">
                          <td className="p-3 px-4"><StatusBadge status={result.status} /></td>
                          <td className="p-3 px-4 font-mono text-brand-accent font-bold">{result.op}</td>
                          <td className="p-3 px-4 font-mono text-white">{result.dataPainel ? formatToBRLDate(result.dataPainel) : '-'}</td>
                          <td className="p-3 px-4 font-mono text-white">{result.dataSistema ? formatToBRLDate(result.dataSistema) : '-'}</td>
                          <td className="p-3 px-4 text-white text-sm">
                            <div className="flex flex-col gap-1">
                              <span>{result.setor}</span>
                              {getSectorSankhyaCodes(result.setor).length > 0 && (
                                <span className="text-[10px] font-bold tracking-wide text-brand-muted">
                                  Cód. Sankhya: {getSectorSankhyaCodes(result.setor).join(' / ')}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="p-3 px-4 font-mono text-white">{result.qtdPainel ?? '-'}</td>
                          <td className="p-3 px-4 font-mono text-white">{result.qtdSistema ?? '-'}</td>
                          <td className="p-3 px-4 text-brand-muted text-xs">{result.observacao}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {isTestModalOpen && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div role="dialog" aria-modal="true" aria-labelledby="test-modal-title" className="panel-shadow flex max-h-[92vh] w-full max-w-[650px] flex-col overflow-hidden rounded-2xl border border-brand-border bg-brand-card">
            <div className="flex items-start justify-between gap-4 border-b border-brand-border px-5 py-4">
              <div className="flex items-start gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-brand-accent/20 bg-brand-accent/10 text-brand-accent">
                  <FlaskConical className="h-5 w-5" />
                </span>
                <div>
                  <h2 id="test-modal-title" className="text-lg font-bold tracking-tight text-white">Testar programação</h2>
                  <p className="mt-1 text-xs text-brand-muted">Simula as datas sem adicionar nada à lista principal.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseTestModal}
                className="ui-icon-button"
                aria-label="Fechar simulação"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="border-b border-brand-border bg-brand-panel/35 p-5">
              <label htmlFor="simulation-mf-date" className="mb-2 block text-[10px] font-bold uppercase tracking-[0.2em] text-brand-muted">
                Data da Montagem Final
              </label>
              <div className="flex flex-col gap-3 sm:flex-row">
                <input
                  id="simulation-mf-date"
                  type="date"
                  value={testMfDate}
                  onChange={(e) => setTestMfDate(e.target.value)}
                  className="ui-field flex-1"
                />
                <button
                  type="button"
                  onClick={handleRunTestProgramming}
                  className="ui-button ui-button-primary px-5"
                >
                  Simular datas
                </button>
              </div>
              <p className="mt-3 text-xs text-brand-muted">
                O cálculo usa o calendário atual, incluindo dias bloqueados e dias extras liberados.
              </p>
            </div>

            <div className="min-h-[150px] flex-1 overflow-auto">
              {testSteps.length === 0 ? (
                <EmptyState compact icon={FlaskConical} title="Aguardando uma data" description="Informe a data da Montagem Final para visualizar a simulação." />
              ) : (
                <table className="w-full border-collapse">
                  <thead className="sticky top-0 border-b border-brand-border bg-brand-panel">
                    <tr className="text-left text-[10px] uppercase tracking-[0.18em] text-brand-muted">
                      <th className="p-3 px-5 font-bold">Setor</th>
                      <th className="p-3 px-5 font-bold w-[190px]">Data Programada</th>
                    </tr>
                  </thead>
                  <tbody>
                    {testSteps.map((step) => (
                      <tr key={step.id} className="border-b border-brand-border/70 transition-colors hover:bg-brand-surface/60">
                        <td className="p-3 px-5 text-white text-sm font-medium">
                          <div className="flex flex-col gap-1">
                            <span>{step.stepName}</span>
                            {getSectorSankhyaCodes(step.stepName).length > 0 && (
                              <span className="text-[10px] font-bold tracking-wide text-brand-muted">
                                Cód. Sankhya: {getSectorSankhyaCodes(step.stepName).join(' / ')}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-3 px-5">
                          <span className="rounded-lg border border-brand-accent/25 bg-brand-accent/10 px-3 py-1.5 font-mono text-sm font-bold text-white">
                            {formatToBRLDate(step.usedDate)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}

      {errorInfo && (
        <div role="alert" className="panel-shadow fixed bottom-5 left-1/2 z-[100] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-red-400/25 bg-[#241317] px-4 py-3 text-sm font-semibold text-red-200">
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-red-400/15 text-red-300">!</span>
          {errorInfo}
        </div>
      )}
    </div>
  );
}

function StatusBadge({ status, title, count }: { status: DisplayStatus; title?: string; count?: number }) {
  return (
    <span title={title} className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${STATUS_BADGE_CLASSES[status]}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {status}
      {count !== undefined && <span className="rounded-md bg-black/15 px-1.5 py-0.5 font-mono font-bold">{count}</span>}
    </span>
  );
}

function EmptyState({ icon: Icon, title, description, compact = false }: { icon: React.ElementType<{ className?: string }>; title: string; description: string; compact?: boolean }) {
  return (
    <div className={`flex h-full flex-col items-center justify-center px-6 text-center ${compact ? 'min-h-[180px] py-8' : 'py-16'}`}>
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-brand-border bg-brand-card text-brand-muted">
        <Icon className="h-6 w-6" />
      </div>
      <h3 className="text-base font-semibold text-white">{title}</h3>
      <p className="mt-2 max-w-md text-sm leading-relaxed text-brand-muted">{description}</p>
    </div>
  );
}

function StatCard({ label, value, accent = false }: { label: string; value: string | number; accent?: boolean }) {
  return (
    <div className="flex min-h-[56px] flex-col justify-center bg-brand-panel/75 px-4 py-2 sm:px-5">
      <span className="mb-1 text-[9px] font-semibold uppercase tracking-[0.18em] text-brand-muted">{label}</span>
      <span className={`font-mono text-xl font-bold tracking-tight ${accent ? 'text-brand-accent' : 'text-white'}`}>{value}</span>
    </div>
  );
}
