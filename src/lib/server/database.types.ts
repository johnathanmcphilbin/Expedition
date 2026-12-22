/**
 * Hand-written types mirroring the SQL migrations.
 * Keep in sync when you add a migration.
 */

export type UserRole = 'participant' | 'reviewer' | 'admin';

export type SubmissionStatus =
	| 'pending'
	| 'in_review'
	| 'approved'
	| 'changes_requested'
	| 'rejected';

export type ReviewDecision = 'approved' | 'changes_requested' | 'rejected';

export type TravelBucket = 'visa' | 'accommodation' | 'flights';

export type TravelBucketsRow = {
	user_id: string;
	visa: number;
	accommodation: number;
	flights: number;
}

export type HourTransactionType =
	| 'checkpoint_approved'
	| 'reward_claimed'
	| 'travel_allocation'
	| 'manual_adjustment'
	| 'referral_reward'
	| 'referral_reversal';

export type UserRow = {
	id: string;
	hackclub_id: string;
	slack_id: string | null;
	email: string | null;
	display_name: string | null;
	avatar_url: string | null;
	role: UserRole;
	/** set once an organiser starts arranging this person's travel — freezes their fund */
	travel_locked_at: string | null;
	/** why they can't come to the event (e.g. visa refused), set by an organiser; null if they can */
	cant_come?: string | null;
	/** when an organiser banned this participant; null if they are not banned */
	banned_at?: string | null;
	/** why they were banned, for admins; cleared on unban */
	banned_reason?: string | null;
	/** the admin who banned them; cleared on unban */
	banned_by?: string | null;
	/** how review pay reaches them: hours on their account, or cash from an organiser */
	review_pay?: 'hours' | 'cash';
	/** an admin checks this reviewer's approvals before they go to Hack Club */
	review_needs_check?: boolean;
	/** reviewer may release held approvals; not an admin */
	can_admin_check?: boolean;
	/** may give or remove a fraud tick; not an admin */
	can_fraud_check?: boolean;
	/** from Hack Club Auth (birthdate scope), to fill in the submit form */
	hca_birthdate?: string | null;
	/** from Hack Club Auth (address scope), to fill in the submit form */
	hca_address?: { street_address?: string; locality?: string; region?: string; postal_code?: string; country?: string } | null;
	created_at: string;
	updated_at: string;
}

/**
 * A cached row from Hack Club's own "YSWS Project Submission" Airtable table.
 * Hack Club is the source of truth for whether a project was submitted —
 * this is only a local copy, refreshed on demand. `user_id` is null when the
 * submitter's Hackatime ID didn't match a known Expedition account.
 */
export type HackClubSubmissionRow = {
	airtable_record_id: string;
	user_id: string | null;
	hackatime_user_id: string | null;
	first_name: string | null;
	last_name: string | null;
	email: string | null;
	github_username: string | null;
	code_url: string | null;
	playable_url: string | null;
	description: string | null;
	project_names_raw: string | null;
	airtable_status: string | null;
	/** for where-people-are-from analytics; the rest of the address stays in Airtable */
	country: string | null;
	airtable_created_at: string | null;
	synced_at: string;
}

/**
 * Expedition's own review of one Hack Club submission, scoped to one
 * Hackatime project. This — not HackClubSubmissionRow — is what makes hours
 * spendable.
 */
export type SubmissionReviewRow = {
	id: string;
	airtable_record_id: string;
	user_id: string;
	hackatime_project: string;
	/** set when one review covers several Hackatime projects */
	hackatime_projects: string[] | null;
	submitted_hours: number | null;
	approved_hours: number | null;
	status: SubmissionStatus;
	internal_notes: string | null;
	participant_feedback: string | null;
	reviewer_id: string | null;
	reviewed_at: string | null;
	created_at: string;
	updated_at: string;
}

export type QueuedSubmissionStatus = 'pending' | 'changes_requested' | 'rejected' | 'sent';

/**
 * A submission waiting for an Expedition reviewer before it goes to Hack
 * Club. Personal fields (birthday, address) and the screenshot are cleared
 * once it's sent.
 */
export type QueuedSubmissionRow = {
	id: string;
	user_id: string;
	hackatime_user_id: string;
	project_name: string;
	hackatime_projects: string[];
	/** reviewer edits to Hack Club's justification fields, by Airtable field name */
	justifications: Record<string, string | null>;
	hardware: boolean;
	/** they ticked "show this in the library" */
	library_opt_in: boolean;
	code_url: string;
	playable_url: string;
	description: string;
	first_name: string;
	last_name: string;
	email: string;
	github_username: string;
	birthday: string | null;
	address_line1: string | null;
	address_line2: string | null;
	city: string | null;
	state: string | null;
	country: string | null;
	zip: string | null;
	heard_about: string | null;
	doing_well: string | null;
	improve: string | null;
	screenshot_path: string | null;
	screenshot_type: string | null;
	screenshot_name: string | null;
	status: QueuedSubmissionStatus;
	approved_hours: number | null;
	/** Hours this submission is asking to have reviewed: the Hackatime total, or only the new time since the last approval */
	tracked_hours: number | null;
	/** what they say they changed, on their latest resubmission */
	changes_made?: string | null;
	/** when it last entered the queue: submitted, or resubmitted after changes */
	queued_at?: string | null;
	internal_notes: string | null;
	participant_feedback: string | null;
	reviewer_id: string | null;
	reviewed_at: string | null;
	airtable_record_id: string | null;
	/** set while an approve is sending it to Airtable */
	sending_at: string | null;
	sent_at: string | null;
	created_at: string;
	updated_at: string;
	/** expedition submissions, or an in-person Galway hackathon project */
	origin: 'expedition' | 'galway';
	/** Galway submissions.id. Null for a normal Expedition submission. */
	galway_id: number | null;
	/** Free-text team list from Galway. Used to stop a member reviewing it. */
	team_members: string | null;
	/** Reviewer toggle. Galway's form does not record AI use. */
	ai_used: boolean;
	/** Public screenshot link, when the file itself was not copied. */
	screenshot_url: string | null;
}

export type CheckpointVisibility = 'private' | 'waiting' | 'shown' | 'hidden';

/** A progress update posted every 5 tracked hours on a project. */
export type CheckpointRow = {
	id: string;
	user_id: string;
	hackatime_project: string;
	number: number;
	tracked_hours: number;
	worked_on: string;
	next_up: string | null;
	image_path: string | null;
	video_url: string | null;
	visibility: CheckpointVisibility;
	moderated_by: string | null;
	moderated_at: string | null;
	created_at: string;
	updated_at: string;
}

/** Someone's nearest airport, worked out from their submission's city. */
export type TravelOriginRow = {
	user_id: string;
	airport: string;
	airport_name: string;
	airport_city: string | null;
	country_code: string | null;
	to_airport_km: number | null;
	flight_km: number;
	hub: boolean;
	precision: 'city' | 'region' | 'country';
	updated_at: string;
}

export type TripFlightStatus = 'suggested' | 'booked' | 'changed' | 'cancelled';

/** The flight an organiser told someone to take to Dublin, and their booking. */
export type TripFlightRow = {
	user_id: string;
	out_flight: string;
	out_from: string;
	out_departs_local: string | null;
	out_arrives_at: string;
	out_terminal: 'T1' | 'T2' | null;
	ret_flight: string | null;
	ret_departs_at: string | null;
	price_usd: number | null;
	organiser_notes: string | null;
	/** link to the exact flight they should book */
	booking_url: string | null;
	status: TripFlightStatus;
	booked_flight: string | null;
	booked_arrives_at: string | null;
	booking_ref: string | null;
	booked_at: string | null;
	assigned_by: string | null;
	created_at: string;
	updated_at: string;
}

/** A reviewer's "possible fraud" mark on a submission in the review queue. */
export type ReviewFlagRow = {
	item_kind: 'hc' | 'new';
	item_key: string;
	reason: string | null;
	flagged_by: string | null;
	flagged_at: string;
}

export type ApprovalCheckRow = {
	item_kind: 'hc' | 'new';
	item_key: string;
	approved_by: string;
	approved_hours: number;
	tracked_hours: number | null;
	hackatime_project: string | null;
	internal_notes: string | null;
	participant_feedback: string;
	held_at: string;
}

export type ReviewPayoutRow = {
	item_kind: 'hc' | 'new';
	item_key: string;
	reviewer_id: string;
	amount: number | null;
	/** what the review was worth: $1.00 for an approval, $0.75 for changes or a rejection (before Nov 4 2026: $2.50 for approving 10h+, else $1.50) */
	usd: number;
	paid_at: string;
	paid_as: 'hours' | 'cash';
	cash_paid_at: string | null;
}

export type TravelGrantRequestRow = {
	user_id: string;
	status: 'requested' | 'approved' | 'declined' | 'withdrawn';
	hours_banked: number;
	approved_hours: number;
	hours_needed: number;
	est_travel_usd: number | null;
	home_airport: string | null;
	note: string | null;
	admin_note: string | null;
	requested_at: string;
	decided_at: string | null;
	decided_by: string | null;
}

type AnyRow = Record<string, unknown>;

export type HourTransactionRow = {
	id: string;
	user_id: string;
	amount: number;
	type: HourTransactionType;
	travel_bucket: TravelBucket | null;
	reference_id: string | null;
	note: string | null;
	created_at: string;
	/** set on referral_reward / referral_reversal rows */
	referral_reward_id: string | null;
}

export type HackatimeConnectionRow = {
	user_id: string;
	hackatime_user_id: string | null;
	access_token: string;
	refresh_token: string | null;
	expires_at: string | null;
	scope: string | null;
	connected_at: string;
	updated_at: string;
}

export type SessionRow = {
	token_hash: string;
	user_id: string;
	expires_at: string;
	created_at: string;
	user_agent: string | null;
	ip: string | null;
}

export type ClaimStatus = 'requested' | 'fulfilled' | 'cancelled';

export type RewardClaimRow = {
	id: string;
	user_id: string;
	reward_key: string;
	reward_name: string;
	hours_cost: number;
	status: ClaimStatus;
	note: string | null;
	admin_notes: string | null;
	created_at: string;
	updated_at: string;
	fulfilled_at: string | null;
}

export type MailingSignupRow = {
	email: string;
	created_at: string;
}

/** A Hackatime project the participant picked as one they're working on. */
export type ExpeditionProjectRow = {
	user_id: string;
	hackatime_project: string;
	created_at: string;
}

export type HourBalanceRow = {
	user_id: string;
	hours_earned: number;
	hours_spent: number;
	/** for gear — already excludes hours banked for travel */
	hours_available: number;
	/** banked toward Dublin travel */
	hours_travel: number;
	travel_locked_at: string | null;
}

type Table<Row> = {
	Row: Row;
	Insert: Partial<Row>;
	Update: Partial<Row>;
	Relationships: [];
};

/** Totals across every project — how far around the expedition they are. */
export type ExpeditionProgressRow = {
	user_id: string;
	hours_earned: number;
	hours_target: number;
	checkpoints_reached: number;
	checkpoints_total: number;
	percent_complete: number;
	hours_remaining: number;
	finished: boolean;
}

export type IrelandSignupStatus = 'pending' | 'approved' | 'rejected' | 'waitlist';

export type IrelandSignupRow = {
	id: string;
	name: string;
	email: string;
	age: number;
	school: string;
	county: string;
	github_username: string | null;
	built_note: string | null;
	built_url: string | null;
	status: IrelandSignupStatus;
	ip_hash: string | null;
	attend_participant_event_id: string | null;
	attend_synced_at: string | null;
	attend_error: string | null;
	decided_at: string | null;
	decided_by: string | null;
	created_at: string;
	updated_at: string;
};

export type IrelandSignupSettingsRow = {
	id: number;
	signups_open: boolean;
	capacity: number;
	updated_at: string;
};

export type IrelandNotifyRow = {
	email: string;
	ip_hash: string | null;
	created_at: string;
};

export type IrelandRpcResult = {
	ok: boolean;
	error?: string;
	id?: string;
	status?: string;
	approved?: number;
	capacity?: number;
	promoted?: number;
};

export interface Database {
	public: {
		Tables: {
			users: Table<UserRow>;
			sessions: Table<SessionRow>;
			hackclub_submissions: Table<HackClubSubmissionRow>;
			submission_reviews: Table<SubmissionReviewRow>;
			mailing_signups: Table<MailingSignupRow>;
			reward_claims: Table<RewardClaimRow>;
			hour_transactions: Table<HourTransactionRow>;
			hackatime_connections: Table<HackatimeConnectionRow>;
			expedition_projects: Table<ExpeditionProjectRow>;
			submission_queue: Table<QueuedSubmissionRow>;
			checkpoints: Table<CheckpointRow>;
			travel_origins: Table<TravelOriginRow>;
			trip_flights: Table<TripFlightRow>;
			review_flags: Table<ReviewFlagRow>;
			fraud_ticks: Table<{ item_kind: 'hc' | 'new'; item_key: string; checked_by: string | null; checked_at: string }>;
			fraud_check_settlements: Table<{
				id: string;
				checker_id: string;
				checks: number;
				usd: number;
				paid_at: string;
				paid_by: string | null;
			}>;
			approval_checks: Table<ApprovalCheckRow>;
			pending_roles: Table<{
				id: string;
				email: string;
				role: UserRole;
				review_needs_check: boolean;
				created_at: string;
			}>;
			review_payouts: Table<ReviewPayoutRow>;
			outreach_access: Table<{ email: string; added_by: string | null; added_at: string }>;
			outreach_contacts: Table<{ user_id: string; contacted_by: string | null; contacted_at: string; note: string | null }>;
			review_decisions: Table<{
				id: string;
				item_kind: 'hc' | 'new';
				item_key: string;
				reviewer_id: string | null;
				decision: 'approved' | 'changes_requested' | 'rejected';
				approved_hours: number | null;
				tracked_hours: number | null;
				hardware: boolean;
				decided_at: string;
				waited_hours: number | null;
			}>;
			review_claims: Table<{ item_kind: 'hc' | 'new'; item_key: string; reviewer_id: string; claimed_at: string; expires_at: string | null; held: boolean }>;
			daily_project_coding: Table<{ user_id: string; day: string; project: string; seconds: number; fetched_at: string }>;
			travel_grant_requests: Table<TravelGrantRequestRow>;
			referral_config: Table<AnyRow>;
			travel_claims: Table<{
				id: string;
				user_id: string;
				bucket: 'visa' | 'flights' | 'accommodation';
				hours: number;
				usd: number;
				status: 'requested' | 'approved' | 'declined' | 'withdrawn' | 'paid';
				note: string | null;
				admin_note: string | null;
				requested_at: string;
				decided_at: string | null;
				decided_by: string | null;
				paid_at: string | null;
				paid_by: string | null;
			}>;
			travel_payouts: Table<{
				id: string;
				user_id: string;
				bucket: 'visa' | 'flights' | 'accommodation';
				amount_usd: number;
				note: string | null;
				paid_by: string | null;
				paid_at: string;
			}>;
			flight_quotes: Table<{
				airport: string;
				destination: string | null;
				price_usd: number | null;
				airlines: string | null;
				stops: number | null;
				depart_local: string | null;
				arrive_local: string | null;
				link: string | null;
				fetched_at: string;
			}>;
			qualification_claims: Table<{
				user_id: string;
				status: 'requested' | 'approved' | 'declined';
				trip_cost_usd: number;
				flight_link: string | null;
				approved_hours: number;
				note: string | null;
				admin_note: string | null;
				requested_at: string;
				decided_at: string | null;
				decided_by: string | null;
			}>;
			referral_codes: Table<{ code: string; user_id: string; active: boolean; created_at: string }>;
			referral_attributions: Table<{
				referred_id: string;
				referrer_id: string;
				code: string;
				source: string;
				clicked_at: string | null;
				attributed_at: string;
				status: 'active' | 'held' | 'rejected';
				flag: string | null;
			}>;
			referral_events: Table<{ id: number; code: string; type: 'click' | 'signup'; visitor_hash: string | null; created_at: string }>;
			referral_rewards: Table<{
				id: string;
				referrer_id: string;
				referred_id: string;
				review_id: string;
				project_names: string[];
				approved_hours: number;
				amount_cents: number;
				hours: number;
				status: 'earned' | 'reversed';
				note: string | null;
				created_at: string;
				reversed_at: string | null;
			}>;
			admin_actions: Table<{ id: number; admin_id: string | null; action: string; target: string | null; note: string | null; created_at: string }>;
			files: Table<{
				bucket: string;
				path: string;
				content_type: string | null;
				size: number;
				bytes: string;
				created_at: string;
			}>;
			ireland_signups: Table<IrelandSignupRow>;
			ireland_signup_settings: Table<IrelandSignupSettingsRow>;
			ireland_notify_emails: Table<IrelandNotifyRow>;
		};
		Views: {
			user_hour_balances: { Row: HourBalanceRow; Relationships: [] };
			user_expedition_progress: { Row: ExpeditionProgressRow; Relationships: [] };
			user_travel_buckets: { Row: TravelBucketsRow; Relationships: [] };
		};
		Functions: {
			reopen_review: {
				Args: { p_review_id: string; p_admin_id: string };
				Returns: void;
			};
			reverse_approved_review: {
				Args: { p_review_id: string; p_admin_id: string; p_reason: string };
				Returns: number;
			};
			move_travel_hours: {
				Args: { p_user_id: string; p_hours: number; p_bucket: TravelBucket };
				Returns: void;
			};
			claim_reward: {
				Args: {
					p_user_id: string;
					p_reward_key: string;
					p_reward_name: string;
					p_hours_cost: number;
					p_note?: string | null;
				};
				Returns: string;
			};
			award_challenge: {
				Args: {
					p_user_id: string;
					p_key: string;
					p_name: string;
					p_spots: number;
					p_spend: number;
					p_since: string;
				};
				Returns: boolean;
			};
			cancel_reward_claim: {
				Args: {
					p_claim_id: string;
					p_admin_id: string;
					p_admin_notes?: string | null;
				};
				Returns: void;
			};
			referral_pay_for_review: { Args: { p_review_id: string }; Returns: string };
			referral_reconcile: { Args: Record<string, never>; Returns: number };
			referral_reverse: { Args: { p_reward_id: string; p_admin_id: string; p_note: string | null }; Returns: boolean };
			ireland_create_signup: {
				Args: {
					p_name: string;
					p_email: string;
					p_age: number;
					p_school: string;
					p_county: string;
					p_github: string | null;
					p_built_note: string | null;
					p_built_url: string | null;
					p_ip_hash: string | null;
					p_capacity: number;
					p_open: boolean;
					p_rate_limit: number;
					p_window_secs: number;
				};
				Returns: IrelandRpcResult;
			};
			ireland_set_status: {
				Args: {
					p_id: string;
					p_status: string;
					p_override: boolean;
					p_admin: string;
					p_capacity: number;
				};
				Returns: IrelandRpcResult;
			};
			ireland_fill_waitlist: {
				Args: { p_capacity: number };
				Returns: number;
			};
			take_approval_check: {
				Args: { p_actor: string; p_kind: string; p_key: string };
				Returns: ApprovalCheckRow | null;
			};
			update_held_approval_check: {
				Args: {
					p_actor: string;
					p_kind: string;
					p_key: string;
					p_approved_hours: number;
					p_tracked_hours: number | null;
					p_hackatime_project: string | null;
					p_touch_project: boolean;
					p_internal_notes: string | null;
					p_participant_feedback: string;
				};
				Returns: void;
			};
			restore_approval_check: {
				Args: {
					p_actor: string;
					p_kind: string;
					p_key: string;
					p_approved_by: string;
					p_approved_hours: number;
					p_tracked_hours: number | null;
					p_hackatime_project: string | null;
					p_internal_notes: string | null;
					p_participant_feedback: string;
					p_held_at: string;
				};
				Returns: void;
			};
			review_hackclub_submission: {
				Args: {
					p_review_id: string;
					p_reviewer_id: string;
					p_status: SubmissionStatus;
					p_approved_hours?: number | null;
					p_internal_notes?: string | null;
					p_participant_feedback?: string | null;
					p_submitted_hours?: number | null;
				};
				Returns: string;
			};
			can_review_galway: {
				Args: { p_user_id: string };
				Returns: boolean;
			};
			galway_write: {
				Args: {
					p_reviewer_id: string;
					p_id: string;
					p_status: string | null;
					p_ai_used: boolean;
					p_internal_notes: string | null;
					p_participant_feedback: string | null;
					p_justifications: Record<string, string | null>;
					p_code_url: string | null;
					p_playable_url: string | null;
					p_description: string | null;
					p_reopen: boolean;
					p_approved_hours: number;
				};
				Returns: void;
			};
			galway_begin_airtable: {
				Args: { p_reviewer_id: string; p_id: string };
				Returns: string | null;
			};
			galway_store_airtable_id: {
				Args: { p_reviewer_id: string; p_id: string; p_record_id: string };
				Returns: void;
			};
			galway_finish_airtable: {
				Args: { p_reviewer_id: string; p_id: string; p_clear_screenshot: boolean };
				Returns: void;
			};
			galway_unlock_airtable: {
				Args: { p_id: string };
				Returns: void;
			};
		};
		Enums: {
			user_role: UserRole;
			submission_status: SubmissionStatus;
			review_decision: ReviewDecision;
			hour_transaction_type: HourTransactionType;
			claim_status: ClaimStatus;
			travel_bucket: TravelBucket;
			queued_submission_status: QueuedSubmissionStatus;
			checkpoint_visibility: CheckpointVisibility;
		};
	};
}
