import * as React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.ts';

const buttonVariants = cva(
  [
    'inline-flex items-center justify-center gap-2 whitespace-nowrap',
    'rounded-xl font-[550] tracking-[-0.008em]',
    'transition-[background-color,box-shadow,color,border-color,transform] duration-200 ease-apple',
    'active:scale-[0.975] disabled:pointer-events-none disabled:opacity-45 disabled:active:scale-100',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600/55 focus-visible:ring-offset-2 focus-visible:ring-offset-white',
    'cursor-pointer shrink-0 select-none',
  ].join(' '),
  {
    variants: {
      variant: {
        default:
          'bg-indigo-600 text-white shadow-[0_1px_2px_rgba(16,24,40,0.12),inset_0_1px_0_rgba(255,255,255,0.18)] hover:bg-indigo-700 hover:shadow-[0_6px_18px_-8px_rgba(74,83,214,0.65)] active:bg-indigo-800',
        secondary:
          'bg-slate-100 text-slate-900 hover:bg-slate-200/80 active:bg-slate-200',
        outline:
          'border border-slate-200 bg-white text-slate-800 shadow-xs hover:bg-slate-50 hover:border-slate-300 active:bg-slate-100',
        ghost: 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 active:bg-slate-200/70',
        destructive:
          'bg-rose-600 text-white shadow-xs hover:bg-rose-700 active:bg-rose-800',
      },
      size: {
        default: 'h-10 px-4 text-sm',
        sm: 'h-9 px-3.5 text-[13px] rounded-[10px]',
        lg: 'h-12 px-7 text-[15px] rounded-2xl',
        icon: 'h-9 w-9 rounded-[10px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, loading = false, disabled, children, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading && !asChild ? (
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 rounded-full border-2 border-current border-t-transparent animate-spin opacity-80"
          />
        ) : null}
        {children}
      </Comp>
    );
  }
);
Button.displayName = 'Button';
