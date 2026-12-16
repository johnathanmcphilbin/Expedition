/** Which review buttons must be confirmed before they submit. */
export type ReviewDecision = 'approve' | 'reject';

export function reviewDecision(control: {
	name: string | null;
	value: string | null;
	confirm: string | null;
}): ReviewDecision | null {
	if (control.confirm === 'approve') return 'approve';
	if (control.name === 'decision' && control.value === 'approve') return 'approve';
	if (control.name === 'status' && control.value === 'approved') return 'approve';
	if ((control.name === 'decision' || control.name === 'status') && control.value === 'rejected') return 'reject';
	return null;
}

/**
 * Focus Confirm only when the decision was opened with a pointer click.
 * Enter submits the form and would also activate a focused Confirm.
 */
export function focusConfirmAfterOpen(pointerDetail: number): boolean {
	return pointerDetail > 0;
}

export function confirmLine(kind: ReviewDecision, title: string, hours: string): string {
	const name = title.trim() || 'this project';
	if (kind === 'reject') return `Are you sure? Reject ${name}?`;
	const amount = hours.trim();
	if (!amount) return `Are you sure? Approve ${name}?`;
	return `Are you sure? Approve ${name} for ${amount}h`;
}
