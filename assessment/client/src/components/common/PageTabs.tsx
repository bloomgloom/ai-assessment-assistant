import { ReactNode } from 'react';
import { ToolbarOverflow } from './ToolbarOverflow';

export interface PageTab<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  color?: 'amber' | 'green' | 'blue' | 'purple';
}

const activeClass = {
  amber: 'border-amber-500 text-amber-700',
  green: 'border-green-500 text-green-700',
  blue: 'border-blue-500 text-blue-700',
  purple: 'border-purple-500 text-purple-700',
};

export interface PageTabsConfig<T extends string = string> {
  value: T;
  tabs: PageTab<T>[];
  onChange: (value: T) => void;
}

export function PageTabs<T extends string>({ value, tabs, onChange }: PageTabsConfig<T>) {
  const items = tabs.map(tab => {
    const active = value === tab.value;
    const color = tab.color || 'blue';
    const control = (
      <button
        key={tab.value}
        type="button"
        aria-pressed={active}
        className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${active ? activeClass[color] : 'border-transparent text-gray-500 hover:text-gray-700'}`}
        onClick={() => onChange(tab.value)}
      >
        {tab.icon}
        {tab.label}
      </button>
    );
    return {
      key: tab.value,
      control,
      measure: control,
      menu: <button type="button" role="menuitemradio" aria-checked={active} data-dismiss-toolbar-menu
        className="toolbar-menu-item" onClick={() => onChange(tab.value)}>
        <span className="flex w-5 shrink-0 justify-center">{tab.icon}</span>
        <span>{tab.label}</span>
        {active && <span aria-hidden="true" className="ml-auto pl-2 text-xs">✓</span>}
      </button>,
    };
  });
  return <ToolbarOverflow className="border-b border-gray-200 bg-white px-4" items={items} />;
}
