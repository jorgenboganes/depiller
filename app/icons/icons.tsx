export const CopyIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M9 9h10v12H9V9Z"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinejoin="round"
		/>
		<path
			d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

export const PlusIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M12 5v14M5 12h14"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

export const MinusIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M6 12h12"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

export const CheckIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M20 7 10 17l-4-4"
			stroke="currentColor"
			strokeWidth="1.9"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);
