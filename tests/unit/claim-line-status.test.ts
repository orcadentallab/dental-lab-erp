import { describe, expect, it } from 'vitest';
import { getClaimLineStatus, isClaimLineStatus } from '../../src/lib/claimLineStatus';

const pendingLine = {
    claimed: 500,
    accepted: null,
    linked: false,
    freeModification: false,
    rejected: false,
    conflict: false,
    exact: false,
    manualReview: false,
    hasNoMatch: false,
    equalCost: false,
};

describe('claim line status', () => {
    it.each([
        [{ linked: true }, 'linkedPending'],
        [{ linked: true, claimed: null }, 'linkedMissingAmount'],
        [{ linked: true, accepted: 0 }, 'acceptedBelowClaim'],
        [{ accepted: 400 }, 'acceptedBelowClaim'],
        [{ accepted: 600 }, 'acceptedAboveClaim'],
        [{ accepted: 0, rejected: true }, 'rejected'],
        [{ linked: true, accepted: 500, equalCost: true, undelivered: true }, 'undelivered'],
        [{ exact: true, undelivered: true }, 'undelivered'],
        [{ linked: true, accepted: 0, rejected: true, undelivered: true }, 'rejected'],
        [{ accepted: 500, equalCost: true }, 'matched'],
        [{ accepted: 500 }, 'reviewed'],
        [{ conflict: true, exact: true }, 'conflicting'],
        [{ exact: true }, 'exact'],
        [{ manualReview: true, hasNoMatch: true }, 'manualReview'],
        [{ hasNoMatch: true }, 'noMatch'],
        [{ freeModification: true }, 'freePending'],
        [{ freeModification: true, noCharge: true, accepted: 0 }, 'freeResolved'],
        [{ voidAtSource: true, linked: true }, 'void'],
        [{}, 'pending'],
    ])('classifies %j as %s', (changes, expected) => {
        const status = getClaimLineStatus({ ...pendingLine, ...changes });
        expect(status).toBe(expected);
        expect(isClaimLineStatus(status)).toBe(true);
    });
});
