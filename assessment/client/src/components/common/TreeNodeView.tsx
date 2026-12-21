import { ReactNode, useId, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  Folder,
  LucideIcon,
  Plus,
  Trash2,
  Users,
} from 'lucide-react';
import { Tooltip } from './Tooltip';

export type TreeNodeKind = 'year' | 'semester' | 'grade' | 'subject' | 'domain' | 'room' | 'class';
export type TreeNodeAppearance = 'menu' | 'compact';

export interface TreeNodeLike<TNode> {
  key?: string;
  path?: string;
  label: string;
  kind?: TreeNodeKind;
  children?: TNode[];
  isCustom?: boolean;
  domainName?: string;
  room?: string;
}

export type TreeEditingItem = { key: string; value: string; error?: string };

interface TreeNodeViewProps<TNode extends TreeNodeLike<TNode>> {
  node: TNode;
  depth?: number;
  selected?: (node: TNode) => boolean;
  clickable?: (node: TNode) => boolean;
  onSelect?: (node: TNode) => void;
  canAdd?: (node: TNode) => boolean;
  onAdd?: (node: TNode) => void;
  canDelete?: (node: TNode) => boolean;
  onDelete?: (node: TNode) => void;
  actions?: (node: TNode) => ReactNode;
  editing?: TreeEditingItem | null;
  onEditChange?: (value: string) => void;
  onEditCommit?: () => void;
  onEditCancel?: () => void;
  getKind?: (node: TNode) => TreeNodeKind;
  getKey?: (node: TNode) => string;
  getOpenKey?: (node: TNode) => string | null;
  openStates?: Record<string, boolean>;
  onToggleOpen?: (key: string) => void;
  icon?: (node: TNode) => ReactNode;
  rowClassName?: (node: TNode, selected: boolean) => string;
  visibilityCheck?: (node: TNode) => ReactNode;
  isVisible?: (node: TNode) => boolean;
  appearance?: TreeNodeAppearance;
}

function defaultKind<TNode extends TreeNodeLike<TNode>>(node: TNode): TreeNodeKind {
  if (node.kind) return node.kind;
  if (node.room) return 'room';
  if (node.domainName) return 'domain';
  return 'subject';
}

function iconClass(kind: TreeNodeKind, node: TreeNodeLike<unknown>) {
  if (kind === 'domain') return node.isCustom ? 'text-purple-500' : 'text-green-500';
  if (kind === 'room' || kind === 'class') return 'text-green-500';
  return 'text-blue-400';
}

function IconForKind({ kind, node, size = 13, monochrome }: {
  kind: TreeNodeKind; node: TreeNodeLike<unknown>; size?: number; monochrome?: boolean;
}) {
  const Icon: LucideIcon =
    kind === 'domain'
      ? node.isCustom ? BookOpen : ClipboardCheck
      : kind === 'room'
        ? FileSpreadsheet
        : kind === 'class'
          ? Users
          : Folder;
  return <Icon size={size} aria-hidden="true" className={`shrink-0 ${monochrome ? 'text-current' : iconClass(kind, node)}`} />;
}

function compactLabel(kind: TreeNodeKind, node: TreeNodeLike<unknown>) {
  const name = node.label.trim();
  if (kind === 'domain' || kind === 'subject') return Array.from(name)[0];
  const number = (node.room ?? name).match(/\d+/g)?.at(-1);
  if (kind === 'semester' && number === '1') return '전';
  if (kind === 'semester' && number === '2') return '후';
  return number?.slice(kind === 'year' ? -2 : -1) ?? Array.from(name)[0];
}

function compactColor(kind: TreeNodeKind, label: string | undefined, selected: boolean) {
  if (selected) return 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700';
  if (kind === 'year') return 'border-transparent bg-slate-600 text-white hover:bg-slate-500';
  if (kind === 'semester' && label === '전') return 'border-transparent bg-sky-200 text-sky-800 hover:bg-sky-300';
  if (kind === 'semester' && label === '후') return 'border-transparent bg-amber-200 text-amber-800 hover:bg-amber-300';
  if (kind === 'grade') return 'border-transparent bg-gray-900 text-white hover:bg-gray-700';
  if (kind === 'subject') return 'border-transparent bg-gray-500 text-white hover:bg-gray-600';
  return 'border-gray-200 bg-white text-gray-700 hover:bg-blue-50';
}

export function TreeIconButton({
  title,
  onClick,
  children,
  variant = 'neutral',
  visible = 'hover',
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
  variant?: 'neutral' | 'blue' | 'red' | 'green' | 'purple';
  visible?: 'always' | 'hover' | 'hidden';
}) {
  const color =
    variant === 'red' ? 'text-red-400 hover:bg-red-100 hover:text-red-600' :
      variant === 'blue' ? 'text-blue-500 hover:bg-blue-100' :
        variant === 'green' ? 'text-green-600 hover:bg-green-100' :
          variant === 'purple' ? 'text-violet-600 hover:bg-violet-100' :
            'text-gray-500 hover:bg-gray-100';
  const visibility =
    visible === 'hidden' ? 'invisible' :
      visible === 'always' ? '' :
        'opacity-0 group-hover:opacity-100';
  return (
    <Tooltip content={visible === 'hidden' ? undefined : title} placement="below">
      <button
        className={`${visibility} p-0.5 rounded transition-all ${color}`}
        onClick={(e) => {
          e.stopPropagation();
          onClick();
        }}
        aria-label={title}
        type="button"
      >
        {children}
      </button>
    </Tooltip>
  );
}

export function TreeNodeView<TNode extends TreeNodeLike<TNode>>({
  node,
  depth = 0,
  selected,
  clickable,
  onSelect,
  canAdd,
  onAdd,
  canDelete,
  onDelete,
  actions,
  editing,
  onEditChange,
  onEditCommit,
  onEditCancel,
  getKind = defaultKind,
  getKey = (n) => n.key || n.path || n.label,
  getOpenKey = (n) => n.path || n.key || null,
  openStates,
  onToggleOpen,
  icon,
  rowClassName,
  visibilityCheck,
  isVisible,
  appearance,
}: TreeNodeViewProps<TNode>) {
  const kind = getKind(node);
  const children = (isVisible ? node.children?.filter(isVisible) : node.children) ?? [];
  const hasChildren = children.length > 0;
  const openKey = getOpenKey(node);
  const [localOpen, setLocalOpen] = useState(true);
  const open = openKey && openStates ? (openStates[openKey] ?? true) : localOpen;
  const isEditing = !!editing && editing.key === getKey(node);
  const editError = isEditing ? editing.error : undefined;
  const editErrorId = useId();
  const isSelected = selected?.(node) ?? false;
  const isClickable = clickable?.(node) ?? false;
  const compact = appearance === 'compact';
  const paddingLeft = compact ? undefined : appearance ? `${4 + depth * 7}px` : `${8 + depth * 14}px`;
  const rowClass = rowClassName?.(node, isSelected) ?? (appearance
    ? `group flex items-center rounded-md transition-colors ${compact ? 'relative flex-wrap justify-center gap-y-0.5 py-0.5 text-xs' : 'gap-1 py-1 pr-1 text-sm'} ${isSelected ? 'bg-[#dcd8d9] font-medium text-gray-950' : 'text-gray-700 hover:bg-black/5'}`
    :
    `group flex items-center gap-1 py-1.5 pr-5 rounded text-sm transition-colors ${isSelected
      ? 'bg-blue-100 text-blue-700 font-medium'
      : isClickable
        ? 'cursor-pointer hover:bg-gray-100 text-gray-700'
        : 'hover:bg-gray-50 text-gray-600 font-medium'
    }`);

  const toggleOpen = () => {
    if (!hasChildren) return;
    if (openKey && onToggleOpen) onToggleOpen(openKey);
    else setLocalOpen((current) => !current);
  };

  const compactToggle = compact && hasChildren && !isClickable && !isEditing;
  const badgeText = compact ? compactLabel(kind, node) : undefined;
  const badgeClass = compact ? `flex h-7 w-7 items-center justify-center rounded-md border text-xs font-semibold ${compactColor(kind, badgeText, isSelected)}` : undefined;
  const label = isEditing ? (
    <input
      className="input h-6 min-w-0 flex-1 px-1.5 py-0 text-xs"
      value={editing.value}
      aria-invalid={editError ? true : undefined}
      aria-describedby={editError ? editErrorId : undefined}
      autoFocus
      onChange={(event) => onEditChange?.(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          onEditCommit?.();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          onEditCancel?.();
        }
      }}
      onBlur={editError ? undefined : onEditCommit}
    />
  ) : compact ? (
    <Tooltip content={node.label}>
      {isClickable || compactToggle ? (
        <button type="button" className={badgeClass}
          aria-label={node.label} aria-expanded={compactToggle ? open : undefined}
          aria-current={isSelected ? 'true' : undefined}
          onClick={compactToggle ? toggleOpen : undefined}>
          {badgeText}
        </button>
      ) : <span className={badgeClass}>{badgeText}</span>}
    </Tooltip>
  ) : appearance && isClickable ? (
    <button type="button" className="min-w-0 flex-1 truncate text-left" title={node.label}
      aria-current={isSelected ? 'true' : undefined}>{node.label}</button>
  ) : <span className="min-w-0 flex-1 truncate" title={appearance ? node.label : undefined}>{node.label}</span>;

  return (
    <div>
      <div
        className={rowClass}
        style={{ paddingLeft }}
        onClick={() => {
          if (!isEditing && isClickable) onSelect?.(node);
        }}
      >
        {visibilityCheck?.(node)}
        {hasChildren && !compactToggle && (
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              toggleOpen();
            }}
            className={`shrink-0 rounded text-gray-500 hover:bg-gray-200 ${compact ? 'absolute left-0 top-1/2 -translate-y-1/2 py-1' : 'p-0.5'}`}
            title={open ? '접기' : '펼치기'}
            aria-label={appearance ? `${node.label} ${open ? '접기' : '펼치기'}` : undefined}
            aria-expanded={open}
          >
            {open ? <ChevronDown size={compact ? 10 : 13} /> : <ChevronRight size={compact ? 10 : 13} />}
          </button>
        )}
        {!hasChildren && !compact && <span className="w-[17px] shrink-0" />}
        {!compact && (icon ? icon(node) : <IconForKind kind={kind} node={node} monochrome={Boolean(appearance)} size={kind === 'room' || kind === 'class' ? 14 : 13} />)}
        {label}
        <div className={`flex items-center gap-0.5 shrink-0 empty:hidden ${compact ? 'basis-full flex-wrap justify-center' : ''}`}>
          {actions?.(node)}
          {canAdd?.(node) && onAdd && (
            <TreeIconButton title="하위 항목 추가" onClick={() => onAdd(node)} variant="blue">
              <Plus size={13} />
            </TreeIconButton>
          )}
          {canDelete?.(node) && onDelete && (
            <TreeIconButton title="삭제" onClick={() => onDelete(node)} variant="red">
              <Trash2 size={13} />
            </TreeIconButton>
          )}
        </div>
      </div>
      {editError && (
        <p id={editErrorId} role="alert" className="py-1 pr-2 text-xs text-red-700" style={{ paddingLeft }}>
          {editError}
        </p>
      )}
      {open && children.map((child, index) => (
        <TreeNodeView
          key={getKey(child) || index}
          node={child}
          depth={depth + 1}
          selected={selected}
          clickable={clickable}
          onSelect={onSelect}
          canAdd={canAdd}
          onAdd={onAdd}
          canDelete={canDelete}
          onDelete={onDelete}
          actions={actions}
          editing={editing}
          onEditChange={onEditChange}
          onEditCommit={onEditCommit}
          onEditCancel={onEditCancel}
          getKind={getKind}
          getKey={getKey}
          getOpenKey={getOpenKey}
          openStates={openStates}
          onToggleOpen={onToggleOpen}
          icon={icon}
          rowClassName={rowClassName}
          visibilityCheck={visibilityCheck}
          isVisible={isVisible}
          appearance={appearance}
        />
      ))}
    </div>
  );
}

export { Download, Plus, Trash2 };
