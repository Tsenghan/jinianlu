import React from 'react';
import { RefreshCw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let readable = error.message || '页面渲染出现异常';
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && parsed.operationType && parsed.error) {
        readable = `数据操作（${parsed.operationType}）受限或失败：${parsed.error}`;
      }
    } catch {
      // Plain error message
    }
    return { hasError: true, message: readable };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('ErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#F8F6F1] flex items-center justify-center px-6">
          <div className="max-w-lg w-full bg-white border border-[#E2DDD3] p-8 space-y-5">
            <p className="text-xs tracking-[0.14em] text-[#78716C]">系统保护提示</p>
            <h1 className="font-editorial text-2xl font-semibold text-[#1C1917]">
              档案室视图遇到意外中断
            </h1>
            <p className="text-sm leading-relaxed text-[#57534E]">{this.state.message}</p>
            <div className="pt-2 flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  this.setState({ hasError: false, message: '' });
                  window.location.reload();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                重新载入档案室
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
