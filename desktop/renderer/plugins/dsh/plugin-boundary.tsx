import { Component, type ReactNode } from 'react';
import { dshRuntime } from './runtime';
import { modelCompatibilityText } from '../../../shared/plugins/dsh';
import { t as limitationText } from '../../../shared/locales/dsh';
import { t } from '../../locales/plugins';
import { useModel } from '../../shared/hooks/use-model';

export class PluginBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode; resetKey?: number },
  { error: string }
> {
  state = { error: '' };
  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }
  componentDidUpdate(previous: Readonly<{ resetKey?: number }>) {
    if (this.state.error && previous.resetKey !== this.props.resetKey) this.setState({ error: '' });
  }
  render() {
    return this.state.error
      ? (this.props.fallback ?? (
          <p role="alert">{t('pluginUiFailedToLoad', { error: this.state.error })}</p>
        ))
      : this.props.children;
  }
}

export function DshLimitations({ owner }: { owner?: string }) {
  const runtime = useModel(dshRuntime);
  const limitations = runtime.state.plugins.find((plugin) => plugin.id === owner)?.limitations;
  if (!limitations?.length) return null;
  return (
    <details className="dsh-compatibility">
      <summary>{t('someFeaturesUnavailable')}</summary>
      {limitations.map((key) => (
        <p key={key}>
          {key === 'speechUnsupported'
            ? limitationText('speechUnsupported')
            : runtime.state.modelCompatibility
              ? modelCompatibilityText(runtime.state.modelCompatibility)
              : limitationText('modelService')}
        </p>
      ))}
    </details>
  );
}
