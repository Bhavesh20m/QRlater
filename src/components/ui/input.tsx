import * as React from 'react';
import { cn } from '../../lib/utils.ts';

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>;

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          'flex h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-sm text-slate-900',
          'placeholder:text-slate-400 shadow-[inset_0_1px_1px_rgba(16,24,40,0.02)]',
          'transition-[border-color,box-shadow] duration-200 ease-apple',
          'hover:border-slate-300',
          'focus:outline-none focus:border-indigo-500 focus:ring-4 focus:ring-indigo-600/10',
          'disabled:cursor-not-allowed disabled:bg-slate-50 disabled:opacity-60',
          className
        )}
        ref={ref}
        {...props}
      />
    );
  }
);
Input.displayName = 'Input';
