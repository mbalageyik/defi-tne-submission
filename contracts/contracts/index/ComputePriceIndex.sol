// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IComputePriceIndex, IIndexSource, IndexFlags, IndexPoint} from "../interfaces/IComputePriceIndex.sol";
import {IProviderRegistry} from "../interfaces/IProviderRegistry.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title ComputePriceIndex — the reference price of AI compute, built from on-chain prints.
/// @notice Recorders (CapacityExchange, CommitmentDesk) report every trade as a print. Prints are aggregated
///         per (key, period) as they arrive, with `period = block.timestamp / periodLength`; once a period has
///         ended anyone can publish its point. A point is official (SUFFICIENT, value = period VWAP) only when
///         the period passes every IOSCO Principle 7 data-sufficiency test; otherwise it discloses why and
///         carries the last official value forward.
///
///         Aggregates (all O(1) per print, no loop over prints anywhere): n, volume, Σ price × volume, volume
///         per buyer–seller entity pair (pair = keccak256(abi.encode(buyerEntity, sellerEntity)), ordered),
///         the number of distinct pairs, volume per seller entity and per buyer entity, and the three maxima.
///         Entities come from {IProviderRegistry-entityOf}; a print whose buyer and seller resolve to the same
///         entity is related, is not aggregated and emits PrintExcluded(…, "RELATED").
///
///         Sufficiency tests, in integer arithmetic (V = period volume):
///         n ≥ 5 · pairs ≥ 3 · maxPair × 1e4 ≤ V × 4,000 · maxSeller × 1e4 ≤ V × 3,000 ·
///         maxBuyer × 1e4 ≤ V × 2,000. Outlier band: |VWAP − official| × 1e4 > official × 3,000 is an
///         outlier (exactly 30% is not).
///
///         Edge semantics (each one is pinned by a test in ComputePriceIndex.t.sol):
///         - Keys. A key becomes known on its first recordPrint (a related print included) or its first
///           setLabel; its first period is the period of that event and is never earlier than any of its
///           prints.
///         - Sequence. Points of a key are published strictly in sequence, one per period, from its first
///           period on: publish(key, p) accepts only p == keyInfo(key).nextPeriod (the first period for the
///           first point, else the newest published period + 1), and only once p has ended. Publishing a
///           period again reverts AlreadyPublished; an older period after a newer one, a period before the
///           first period, or a period that skips ahead all revert PeriodOutOfSequence. So a period with
///           prints can never be skipped, every period from the first one gets exactly one point, and
///           publishedPeriods(key) is contiguous and ascending. A keeper catches up by publishing
///           nextPeriod until it reaches the current period.
///         - Zero prints. A period without arm's-length prints is published with NO_TRADES (which replaces
///           LOW_N and LOW_PAIRS, both implied), vwap 0, volume 0, and value = the last official value with
///           CARRIED, or value 0 without CARRIED while the key has no official value.
///         - Insufficient period (n > 0, some test fails): flags = the flag of every failing test; value =
///           the last official value with CARRIED, or 0 without CARRIED while there is none.
///         - First point. The first sufficient point has no outlier test: value = VWAP, SUFFICIENT, and it
///           becomes the official value.
///         - Outlier hold. A sufficient point outside the band is published with OUTLIER_HOLD | CARRIED and
///           value = the last official value; the official value does not change.
///         - Drift hold (security review finding 16: the band alone bounds only the step per period, so the
///           official value could be walked 29% per period without limit). A sufficient point inside the
///           band is also held when its VWAP is more than DRIFT_BAND_BPS away from the drift reference: the
///           value of the published point DRIFT_LOOKBACK_PERIODS periods earlier, or of the drift anchor if
///           that is later. The anchor is the period of the key's first official value, moved forward by
///           every release (the administrator confirmed that level).
///         - Release. releaseHold (GOVERNOR_ROLE) turns a held point into value = VWAP, flags =
///           SUFFICIENT | RELEASED (OUTLIER_HOLD and CARRIED cleared), publishedAt = the release time. The
///           released VWAP becomes the official value only if no later period has set one already. A release
///           in the same second as the publication of the held point reverts ReleaseTooSoon, so the released
///           version always carries a strictly newer publishedAt (broadcasters and mirrors key versions on it).
///         - Carry after a hold. While a hold is pending, later periods carry, and are outlier-tested
///           against, the official value from before the hold. Points published before a release keep the
///           value they were published with; the released value is carried from the next published point.
///         - Immutability. A published point never changes, except a held point through releaseHold, which
///           rewrites exactly value, flags and publishedAt.
///         - Flags. SUFFICIENT ⇔ value is the period's own VWAP; CARRIED ⇔ value is the official value
///           carried from an earlier period; neither ⇔ value 0 (no official value yet). OUTLIER_HOLD ⇔ the
///           point is currently held.
///         - latest(key) is the newest published point whatever its flags (in its released form after a
///           release); pointAt(key, p) is the stored point, or an all-zero point when p is unpublished.
///           Neither reverts. lastPrint(key) is the last arm's-length print (related prints excluded).
///         - Labels. setLabel (GOVERNOR_ROLE or RECORDER_ROLE) sets or replaces a key's label (1–64 bytes);
///           label(key) is "" for a key never labelled.
/// @dev The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin`; RECORDER_ROLE is granted
///      afterwards to CapacityExchange and CommitmentDesk.
contract ComputePriceIndex is IComputePriceIndex, AccessControl {
    using SafeCast for uint256;

    /// @notice Index administrator: releases outlier holds, sets labels.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;
    /// @notice Records prints and sets labels (CapacityExchange, CommitmentDesk).
    bytes32 public constant RECORDER_ROLE = Roles.RECORDER_ROLE;

    /// @notice Sufficiency: at least this many arm's-length transactions in the period.
    uint32 public constant MIN_TRANSACTIONS = 5;
    /// @notice Sufficiency: at least this many distinct unrelated buyer–seller entity pairs.
    uint32 public constant MIN_PAIRS = 3;
    /// @notice Sufficiency: no buyer–seller pair above this share of period volume (bps).
    uint256 public constant MAX_PAIR_SHARE_BPS = 4_000;
    /// @notice Sufficiency: no seller entity above this share of period volume (bps).
    uint256 public constant MAX_SELLER_SHARE_BPS = 3_000;
    /// @notice Sufficiency: no buyer entity above this share of period volume (bps).
    uint256 public constant MAX_BUYER_SHARE_BPS = 2_000;
    /// @notice A sufficient VWAP further than this from the official value (bps of it) is held.
    uint256 public constant OUTLIER_BAND_BPS = 3_000;
    /// @notice A sufficient VWAP further than this from the drift reference (bps of it) is held.
    uint256 public constant DRIFT_BAND_BPS = 5_000;
    /// @notice The drift reference is the point this many periods back (or the drift anchor, if later).
    uint64 public constant DRIFT_LOOKBACK_PERIODS = 24;
    /// @notice Longest label accepted by {setLabel}, in bytes.
    uint256 public constant MAX_LABEL_LENGTH = 64;
    /// @notice PrintExcluded reason for prints between related entities.
    bytes32 public constant RELATED = "RELATED";

    uint256 private constant BPS = 10_000;

    /// @notice Source of entities for the arm's-length test.
    IProviderRegistry public immutable registry;
    uint64 private immutable _periodLength;

    /// @notice Publication state of a key (see {keyInfo}).
    struct KeyInfo {
        bool known; // the key has received a print or a label
        uint64 firstPeriod; // period in which the key became known: its first publishable period
        uint64 nextPeriod; // the only period publish() accepts next (firstPeriod + publishedCount)
        uint64 publishedCount; // points published so far (periods firstPeriod .. nextPeriod − 1)
        uint64 officialValue; // value used for carry-forward and the outlier test; 0 = none yet
        uint64 officialPeriod; // period whose VWAP is the official value (meaningful when officialValue > 0)
    }

    struct KeyState {
        bool known;
        uint64 firstPeriod;
        uint64 publishedCount;
        uint64 officialValue;
        uint64 officialPeriod;
        uint64 lastPrintPrice;
        uint64 lastPrintTime;
        uint64 driftAnchorPeriod; // first official period, moved forward by releases
    }

    struct PeriodAggregate {
        uint32 n;
        uint32 pairs;
        uint128 maxBuyerVolume;
        uint128 volume;
        uint128 maxPairVolume;
        uint128 maxSellerVolume;
        uint256 notional; // Σ price × volume
    }

    bytes32[] private _keys;
    mapping(bytes32 key => KeyState) private _keyState;
    mapping(bytes32 key => string) private _labels;
    mapping(bytes32 key => mapping(uint64 period => PeriodAggregate)) private _aggregates;
    mapping(bytes32 key => mapping(uint64 period => mapping(bytes32 pair => uint128))) private _pairVolume;
    mapping(bytes32 key => mapping(uint64 period => mapping(bytes32 entity => uint128))) private _sellerVolume;
    mapping(bytes32 key => mapping(uint64 period => mapping(bytes32 entity => uint128))) private _buyerVolume;
    mapping(bytes32 key => mapping(uint64 period => IndexPoint)) private _points;

    /// @notice A key received its first print or label; `firstPeriod` is its first publishable period.
    event KeyAdded(bytes32 indexed key, uint64 firstPeriod);

    error ZeroAddress();
    error InvalidPeriodLength();
    /// @notice A print with zero volume carries no price information and is refused.
    error ZeroVolume();
    /// @notice publish() for a key that never received a print or a label.
    error UnknownKey(bytes32 key);
    /// @notice publish() for a period other than the next one in the key's sequence.
    error PeriodOutOfSequence(bytes32 key, uint64 period, uint64 expected);
    /// @notice An empty label, or one longer than {MAX_LABEL_LENGTH} bytes.
    error InvalidLabel();
    /// @notice releaseHold in the same second the held point was published (the version would not change).
    error ReleaseTooSoon(bytes32 key, uint64 period);

    constructor(address admin, IProviderRegistry registry_, uint64 periodLength_) {
        if (admin == address(0) || address(registry_) == address(0)) revert ZeroAddress();
        if (periodLength_ == 0) revert InvalidPeriodLength();
        registry = registry_;
        _periodLength = periodLength_;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
    }

    // ── Prints ──────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IComputePriceIndex
    /// @dev Reverts ZeroPrice, ZeroVolume or ZeroAddress (buyer or seller) on malformed input. A related
    ///      print still makes the key known but touches no aggregate and not lastPrint.
    function recordPrint(bytes32 key, uint64 price, uint128 volume, address buyer, address seller)
        external
        onlyRole(RECORDER_ROLE)
    {
        if (price == 0) revert ZeroPrice();
        if (volume == 0) revert ZeroVolume();
        if (buyer == address(0) || seller == address(0)) revert ZeroAddress();

        uint64 period = currentPeriod();
        KeyState storage k = _touchKey(key, period);

        bytes32 buyerEntity = registry.entityOf(buyer);
        bytes32 sellerEntity = registry.entityOf(seller);
        if (buyerEntity == sellerEntity) {
            emit PrintExcluded(key, period, price, buyer, seller, RELATED);
            return;
        }

        _aggregate(key, period, price, volume, buyerEntity, sellerEntity);
        k.lastPrintPrice = price;
        k.lastPrintTime = uint64(block.timestamp);

        emit PrintRecorded(key, period, price, volume, buyer, seller, msg.sender);
    }

    // ── Publication ─────────────────────────────────────────────────────────────────────

    /// @inheritdoc IComputePriceIndex
    /// @dev Strictly sequential (see the contract notice): reverts UnknownKey for a key never printed or
    ///      labelled, AlreadyPublished for a published period, PeriodOutOfSequence(key, period, expected) for
    ///      any other period but the next one, and PeriodNotEnded while the next period is still running.
    function publish(bytes32 key, uint64 period) external returns (IndexPoint memory point) {
        KeyState storage k = _keyState[key];
        if (!k.known) revert UnknownKey(key);
        uint64 next = k.firstPeriod + k.publishedCount;
        if (period != next) {
            if (period < next && period >= k.firstPeriod) revert AlreadyPublished(key, period);
            revert PeriodOutOfSequence(key, period, next);
        }
        if (period >= currentPeriod()) revert PeriodNotEnded(period);

        PeriodAggregate storage a = _aggregates[key][period];
        (uint64 value, uint64 vwap, uint16 flags) = _evaluate(key, period, k, a);
        if (flags == IndexFlags.SUFFICIENT) {
            if (k.officialValue == 0) k.driftAnchorPeriod = period;
            k.officialValue = value;
            k.officialPeriod = period;
        }
        k.publishedCount += 1;

        point = IndexPoint({
            period: period,
            value: value,
            vwap: vwap,
            publishedAt: uint64(block.timestamp),
            n: a.n,
            pairs: a.pairs,
            flags: flags,
            volume: a.volume
        });
        _points[key][period] = point;

        emit PointPublished(key, period, value, vwap, point.n, point.pairs, flags, point.volume);
    }

    /// @inheritdoc IComputePriceIndex
    /// @dev Reverts NotHeld unless the point is published and currently carries OUTLIER_HOLD, and
    ///      ReleaseTooSoon in the second it was published. Moves the drift anchor to `period`.
    function releaseHold(bytes32 key, uint64 period) external onlyRole(GOVERNOR_ROLE) {
        IndexPoint storage p = _points[key][period];
        if (p.flags & IndexFlags.OUTLIER_HOLD == 0) revert NotHeld(key, period);
        if (block.timestamp <= p.publishedAt) revert ReleaseTooSoon(key, period);

        uint64 vwap = p.vwap;
        p.value = vwap;
        p.flags = IndexFlags.SUFFICIENT | IndexFlags.RELEASED;
        p.publishedAt = uint64(block.timestamp);

        KeyState storage k = _keyState[key];
        if (period > k.officialPeriod) {
            k.officialValue = vwap;
            k.officialPeriod = period;
        }
        if (period > k.driftAnchorPeriod) k.driftAnchorPeriod = period;

        emit HoldReleased(key, period, vwap);
    }

    // ── Labels ──────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IComputePriceIndex
    /// @dev Reverts AccessControlUnauthorizedAccount(caller, GOVERNOR_ROLE) for callers holding neither role.
    function setLabel(bytes32 key, string calldata label_) external {
        if (!hasRole(GOVERNOR_ROLE, msg.sender) && !hasRole(RECORDER_ROLE, msg.sender)) {
            revert AccessControlUnauthorizedAccount(msg.sender, GOVERNOR_ROLE);
        }
        uint256 length = bytes(label_).length;
        if (length == 0 || length > MAX_LABEL_LENGTH) revert InvalidLabel();
        _touchKey(key, currentPeriod());
        _labels[key] = label_;
        emit KeyLabelled(key, label_);
    }

    /// @inheritdoc IComputePriceIndex
    function label(bytes32 key) external view returns (string memory) {
        return _labels[key];
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IIndexSource
    function latest(bytes32 key) external view returns (IndexPoint memory point) {
        KeyState storage k = _keyState[key];
        if (k.publishedCount != 0) point = _points[key][k.firstPeriod + k.publishedCount - 1];
    }

    /// @inheritdoc IIndexSource
    function pointAt(bytes32 key, uint64 period) external view returns (IndexPoint memory) {
        return _points[key][period];
    }

    /// @inheritdoc IComputePriceIndex
    /// @dev For a published period the flags are the point's current flags; otherwise they are the flags a
    ///      publication would produce now, against the current official value (provisional: publishing
    ///      earlier periods first, or a release, can still change the carried value and the outlier test).
    function periodStats(bytes32 key, uint64 period)
        external
        view
        returns (uint32 n, uint32 pairs, uint128 volume, uint64 vwap, uint16 provisionalFlags)
    {
        PeriodAggregate storage a = _aggregates[key][period];
        n = a.n;
        pairs = a.pairs;
        volume = a.volume;
        IndexPoint storage p = _points[key][period];
        if (p.publishedAt != 0) return (n, pairs, volume, p.vwap, p.flags);
        (, vwap, provisionalFlags) = _evaluate(key, period, _keyState[key], a);
    }

    /// @inheritdoc IComputePriceIndex
    function periodLength() external view returns (uint64) {
        return _periodLength;
    }

    /// @inheritdoc IComputePriceIndex
    function currentPeriod() public view returns (uint64) {
        return uint64(block.timestamp / _periodLength);
    }

    /// @inheritdoc IComputePriceIndex
    /// @dev In the order keys became known.
    function keys() external view returns (bytes32[] memory) {
        return _keys;
    }

    /// @inheritdoc IComputePriceIndex
    /// @dev Contiguous by construction: firstPeriod, firstPeriod + 1, …, newest published period.
    function publishedPeriods(bytes32 key) external view returns (uint64[] memory periods) {
        KeyState storage k = _keyState[key];
        uint64 first = k.firstPeriod;
        periods = new uint64[](k.publishedCount);
        for (uint256 i = 0; i < periods.length; ++i) {
            periods[i] = first + uint64(i);
        }
    }

    /// @inheritdoc IComputePriceIndex
    /// @dev The last arm's-length print; (0, 0) before the first one.
    function lastPrint(bytes32 key) external view returns (uint64 price, uint64 timestamp) {
        KeyState storage k = _keyState[key];
        return (k.lastPrintPrice, k.lastPrintTime);
    }

    /// @notice Period of the drift anchor of `key` (its first official period, moved forward by releases);
    ///         0 before the first official value.
    function driftAnchorPeriod(bytes32 key) external view returns (uint64) {
        return _keyState[key].driftAnchorPeriod;
    }

    /// @notice Publication state of `key`: the keeper publishes `nextPeriod` while it is below
    ///         {currentPeriod}. All zero for an unknown key.
    function keyInfo(bytes32 key) external view returns (KeyInfo memory info) {
        KeyState storage k = _keyState[key];
        info = KeyInfo({
            known: k.known,
            firstPeriod: k.firstPeriod,
            nextPeriod: k.firstPeriod + k.publishedCount,
            publishedCount: k.publishedCount,
            officialValue: k.officialValue,
            officialPeriod: k.officialPeriod
        });
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    function _touchKey(bytes32 key, uint64 period) private returns (KeyState storage k) {
        k = _keyState[key];
        if (!k.known) {
            k.known = true;
            k.firstPeriod = period;
            _keys.push(key);
            emit KeyAdded(key, period);
        }
    }

    /// @dev O(1) update of one arm's-length print into its (key, period) aggregates.
    function _aggregate(
        bytes32 key,
        uint64 period,
        uint64 price,
        uint128 volume,
        bytes32 buyerEntity,
        bytes32 sellerEntity
    ) private {
        PeriodAggregate storage a = _aggregates[key][period];
        a.n += 1;
        a.volume += volume;
        a.notional += uint256(price) * volume;

        bytes32 pair = keccak256(abi.encode(buyerEntity, sellerEntity));
        uint128 pairVolume = _accumulate(_pairVolume[key][period], pair, volume);
        if (pairVolume == volume) a.pairs += 1; // volume > 0: the pair had none before this print
        if (pairVolume > a.maxPairVolume) a.maxPairVolume = pairVolume;

        uint128 sellerVolume = _accumulate(_sellerVolume[key][period], sellerEntity, volume);
        if (sellerVolume > a.maxSellerVolume) a.maxSellerVolume = sellerVolume;

        uint128 buyerVolume = _accumulate(_buyerVolume[key][period], buyerEntity, volume);
        if (buyerVolume > a.maxBuyerVolume) a.maxBuyerVolume = buyerVolume;
    }

    function _accumulate(mapping(bytes32 => uint128) storage volumes, bytes32 id, uint128 volume)
        private
        returns (uint128 total)
    {
        total = volumes[id] + volume;
        volumes[id] = total;
    }

    /// @dev Value, VWAP and flags of a period given the key's current official value (see the notice).
    function _evaluate(bytes32 key, uint64 period, KeyState storage k, PeriodAggregate storage a)
        private
        view
        returns (uint64 value, uint64 vwap, uint16 flags)
    {
        uint256 volume = a.volume;
        // VWAP is a volume-weighted mean of uint64 prices, so it fits in uint64.
        if (volume != 0) vwap = (a.notional / volume).toUint64();
        uint16 reasons = _insufficiency(a);
        uint64 official = k.officialValue;
        if (reasons != 0) {
            flags = reasons;
            if (official != 0) {
                value = official;
                flags |= IndexFlags.CARRIED;
            }
        } else if (official != 0 && (_isOutlier(vwap, official) || _drifted(key, period, k, vwap))) {
            value = official;
            flags = IndexFlags.OUTLIER_HOLD | IndexFlags.CARRIED;
        } else {
            value = vwap;
            flags = IndexFlags.SUFFICIENT;
        }
    }

    /// @dev Flags of every failed sufficiency test; NO_TRADES alone for an empty period; 0 if sufficient.
    function _insufficiency(PeriodAggregate storage a) private view returns (uint16 flags) {
        uint32 n = a.n;
        if (n == 0) return IndexFlags.NO_TRADES;
        if (n < MIN_TRANSACTIONS) flags |= IndexFlags.LOW_N;
        if (a.pairs < MIN_PAIRS) flags |= IndexFlags.LOW_PAIRS;
        uint256 volume = a.volume;
        if (uint256(a.maxPairVolume) * BPS > volume * MAX_PAIR_SHARE_BPS) flags |= IndexFlags.PAIR_CONCENTRATION;
        if (uint256(a.maxSellerVolume) * BPS > volume * MAX_SELLER_SHARE_BPS) {
            flags |= IndexFlags.CONTRIBUTOR_CONCENTRATION;
        }
        if (uint256(a.maxBuyerVolume) * BPS > volume * MAX_BUYER_SHARE_BPS) flags |= IndexFlags.BUYER_CONCENTRATION;
    }

    /// @dev True when `vwap` is more than DRIFT_BAND_BPS away from the value of the drift reference point.
    function _drifted(bytes32 key, uint64 period, KeyState storage k, uint64 vwap) private view returns (bool) {
        uint64 ref = period > DRIFT_LOOKBACK_PERIODS ? period - DRIFT_LOOKBACK_PERIODS : 0;
        if (ref < k.driftAnchorPeriod) ref = k.driftAnchorPeriod;
        uint64 anchor = _points[key][ref].value;
        if (anchor == 0) return false;
        uint256 diff = vwap > anchor ? vwap - anchor : anchor - vwap;
        return diff * BPS > uint256(anchor) * DRIFT_BAND_BPS;
    }

    function _isOutlier(uint64 vwap, uint64 official) private pure returns (bool) {
        uint256 diff = vwap > official ? vwap - official : official - vwap;
        return diff * BPS > uint256(official) * OUTLIER_BAND_BPS;
    }
}
