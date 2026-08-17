import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error?: Error;
}

/**
 * 错误边界：捕获子组件渲染错误，避免白屏，显示友好提示 + 重试。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: unknown): void {
    // 上报错误（可接入 Sentry）
    console.error("[ErrorBoundary]", error, info);
  }

  private reset = (): void => {
    this.setState({ hasError: false, error: undefined });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) return this.props.fallback;
      return (
        <div className="error-boundary">
          <div className="error-icon">😿</div>
          <div className="error-title">哎呀，宠物打了个盹</div>
          <div className="error-detail">
            {this.state.error?.message ?? "发生未知错误"}
          </div>
          <button className="cb-btn" onClick={this.reset}>
            重新加载
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
