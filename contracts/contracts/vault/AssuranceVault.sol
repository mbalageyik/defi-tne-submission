// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC4626} from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IAssuranceVault} from "../interfaces/IAssuranceVault.sol";
import {DGT} from "../libraries/DGT.sol";
import {Roles} from "../libraries/Roles.sol";

/// @title AssuranceVault — the T&E Delivery Assurance Fund (ERC-4626 over the settlement token).
/// @notice Liquidity providers deposit the settlement token and receive tneDAF shares. The fund grows
///         with the 40 bps levy on every DGT trade and shrinks when it covers imbalance payments that a
///         defaulting seller's collateral could not meet. Each claim is paid at most once, capped at
///         min(capAbsolute, capBps × totalAssets / 1e4) and by the idle balance. Deposits and
///         withdrawals are never paused.
///
///         Exits are two-step (security review: an LP must not leave between a public, final delivery
///         report and the settlement that draws the claim, nor redeem, settle and re-deposit in one
///         transaction to shrink the cap): {requestExit} opens a window [request + exitCooldown,
///         request + exitCooldown + exitWindow), and withdraw / redeem are possible only inside it
///         (maxWithdraw and maxRedeem are 0 outside it, so ERC-4626 reverts ERC4626ExceededMaxWithdraw /
///         ERC4626ExceededMaxRedeem). The window is fixed when it is requested, and the request covers
///         the shares the owner held then: every share that leaves the account afterwards (transfer,
///         withdraw, redeem) lowers that amount, and shares that arrive (deposit, mint, transfer) neither
///         join it nor cancel it (security review C21: cancelling on arrival let anyone block an LP's exit
///         with one share). Inside the window at most the covered shares can leave, so fresh shares always
///         wait a full cooldown under a request of their own. Shares in cooldown keep bearing cover paid in
///         the meantime. Governance must keep exitCooldown above the exchange's report grace plus
///         settlement latency (defaults: 1 day for a 1 h testnet grace). Residual: an LP that requested
///         earlier can still leave inside its window.
/// @dev Uses OpenZeppelin's virtual-offset protection with `_decimalsOffset() = 6` (share decimals =
///      asset decimals + 6) against first-depositor inflation. Every path that moves tokens is
///      `nonReentrant`. The constructor grants DEFAULT_ADMIN_ROLE and GOVERNOR_ROLE to `admin`;
///      LEVY_ROLE and COVER_ROLE go to CapacityExchange. Trust: DEFAULT_ADMIN_ROLE can grant COVER_ROLE to
///      any account, which can then draw up to the cover cap per fresh claim id; it is meant to move to a
///      multisig with a timelock before mainnet (Roles.sol). capAbsolute is bounded by MAX_CAP_ABSOLUTE.
contract AssuranceVault is IAssuranceVault, ERC4626, AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Pays levies in ({depositLevy}).
    bytes32 public constant LEVY_ROLE = Roles.LEVY_ROLE;
    /// @notice Draws cover ({cover}).
    bytes32 public constant COVER_ROLE = Roles.COVER_ROLE;
    /// @notice Sets the cover caps.
    bytes32 public constant GOVERNOR_ROLE = Roles.GOVERNOR_ROLE;

    /// @notice Default absolute cap per claim: $250,000 (6-decimal settlement token).
    uint256 public constant DEFAULT_CAP_ABSOLUTE = 250_000e6;
    /// @notice Default relative cap per claim: 15% of the fund.
    uint16 public constant DEFAULT_CAP_BPS = 1_500;
    /// @notice Hard ceiling on the relative cap: 50% of the fund per claim.
    uint16 public constant MAX_CAP_BPS = 5_000;
    /// @notice Hard ceiling on the absolute cap: $10,000,000 per claim.
    uint256 public constant MAX_CAP_ABSOLUTE = 10_000_000e6;
    /// @notice Default wait between an exit request and its window: 1 day.
    uint64 public constant DEFAULT_EXIT_COOLDOWN = 1 days;
    /// @notice Default length of an exit window: 2 days.
    uint64 public constant DEFAULT_EXIT_WINDOW = 2 days;
    /// @notice Governance bounds on the cooldown and the window.
    uint64 public constant MIN_EXIT_COOLDOWN = 1 hours;
    uint64 public constant MAX_EXIT_COOLDOWN = 30 days;
    uint64 public constant MIN_EXIT_WINDOW = 1 hours;
    uint64 public constant MAX_EXIT_WINDOW = 30 days;

    /// @notice Absolute per-claim cap, settlement-token base units.
    uint256 public capAbsolute;
    /// @notice Relative per-claim cap, bps of totalAssets().
    uint16 public capBps;
    /// @notice Seconds between {requestExit} and the opening of the exit window.
    uint64 public exitCooldown;
    /// @notice Seconds an exit window stays open.
    uint64 public exitWindow;

    uint256 private _totalLevies;
    uint256 private _totalCovered;

    struct Claim {
        bool processed; // the claim has been handled (it can never be paid again)
        uint248 amount; // amount paid for it (may be 0 when the fund was empty)
    }

    /// @dev An owner's exit request, fixed at request time except `shares`, which every share leaving the
    ///      account lowers; all zero when none.
    struct Exit {
        uint64 opensAt;
        uint64 closesAt;
        uint256 shares;
    }

    mapping(bytes32 claimId => Claim) private _claims;
    mapping(address owner => Exit) private _exits;

    /// @notice `owner` may withdraw or redeem in [opensAt, closesAt), at most the shares it held at the
    ///         request less those that leave the account before ({exitSharesOf}).
    event ExitRequested(address indexed owner, uint64 opensAt, uint64 closesAt);
    event ExitParamsUpdated(uint64 cooldown, uint64 window);

    error ZeroAddress();
    /// @notice The claim has already been processed; a claim is paid at most once.
    error ClaimAlreadyCovered(bytes32 claimId);
    /// @notice A deposit or mint that would issue no shares (the assets would be donated to the fund).
    error ZeroShares();
    /// @notice Exit cooldown or window outside their bounds.
    error InvalidExitParams(uint64 cooldown, uint64 window);

    constructor(address admin, IERC20 asset_)
        ERC20("T&E Delivery Assurance Fund", "tneDAF")
        ERC4626(asset_)
    {
        if (admin == address(0) || address(asset_) == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(GOVERNOR_ROLE, admin);
        _setCaps(DEFAULT_CAP_ABSOLUTE, DEFAULT_CAP_BPS);
        _setExitParams(DEFAULT_EXIT_COOLDOWN, DEFAULT_EXIT_WINDOW);
    }

    // ── Exits (two-step) ────────────────────────────────────────────────────────────────

    /// @notice Starts the caller's exit for every share it holds now: withdraw and redeem of those shares
    ///         open after exitCooldown, for exitWindow. Shares received later are not covered; they need a
    ///         new request, which replaces a pending one (and closes an open window).
    function requestExit() external {
        uint64 opensAt = uint64(block.timestamp) + exitCooldown;
        uint64 closesAt = opensAt + exitWindow;
        _exits[msg.sender] = Exit(opensAt, closesAt, balanceOf(msg.sender));
        emit ExitRequested(msg.sender, opensAt, closesAt);
    }

    /// @notice The exit window of `owner` ([opensAt, closesAt)), all zero without a request.
    function exitWindowOf(address owner) external view returns (uint64 opensAt, uint64 closesAt) {
        Exit storage e = _exits[owner];
        return (e.opensAt, e.closesAt);
    }

    /// @notice The shares `owner`'s exit request still covers: its balance at the request less every share
    ///         that has left the account since (0 without a request). At most these leave in its window.
    function exitSharesOf(address owner) external view returns (uint256) {
        return _exits[owner].shares;
    }

    /// @notice 0 outside the owner's exit window, else the value of {maxRedeem} (rounded down).
    function maxWithdraw(address owner) public view override returns (uint256) {
        return _convertToAssets(maxRedeem(owner), Math.Rounding.Floor);
    }

    /// @notice 0 outside the owner's exit window, else the shares its request still covers.
    function maxRedeem(address owner) public view override returns (uint256) {
        Exit storage e = _exits[owner];
        if (block.timestamp < e.opensAt || block.timestamp >= e.closesAt) return 0;
        return Math.min(e.shares, balanceOf(owner));
    }

    // ── Inflows / outflows ──────────────────────────────────────────────────────────────

    /// @inheritdoc IAssuranceVault
    /// @dev A zero amount is a no-op (a levy that rounds to zero never blocks a trade or settlement).
    function depositLevy(uint256 amount, bytes32 source) external onlyRole(LEVY_ROLE) nonReentrant {
        if (amount == 0) return;
        _totalLevies += amount;
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), amount);
        emit LevyReceived(msg.sender, amount, source);
    }

    /// @inheritdoc IAssuranceVault
    /// @dev Reverts with ClaimAlreadyCovered if `claimId` was processed before, so the per-claim cap
    ///      cannot be bypassed by repeated calls. A claim processed while the fund is empty pays 0.
    function cover(bytes32 claimId, address to, uint256 requested)
        external
        onlyRole(COVER_ROLE)
        nonReentrant
        returns (uint256 paid)
    {
        if (to == address(0)) revert ZeroAddress();
        Claim storage claim = _claims[claimId];
        if (claim.processed) revert ClaimAlreadyCovered(claimId);

        paid = Math.min(requested, Math.min(coverCap(), IERC20(asset()).balanceOf(address(this))));
        claim.processed = true;
        claim.amount = SafeCast.toUint248(paid);
        _totalCovered += paid;
        if (paid != 0) IERC20(asset()).safeTransfer(to, paid);

        emit Covered(claimId, to, requested, paid);
    }

    // ── Governance ──────────────────────────────────────────────────────────────────────

    /// @inheritdoc IAssuranceVault
    /// @dev Also reverts InvalidCaps for capAbsolute above MAX_CAP_ABSOLUTE.
    function setCaps(uint256 capAbsolute_, uint16 capBps_) external onlyRole(GOVERNOR_ROLE) {
        _setCaps(capAbsolute_, capBps_);
    }

    /// @notice GOVERNOR_ROLE. Exit cooldown and window for later requests (pending windows keep theirs).
    ///         MIN_EXIT_COOLDOWN ≤ cooldown ≤ MAX_EXIT_COOLDOWN, MIN_EXIT_WINDOW ≤ window ≤ MAX_EXIT_WINDOW.
    function setExitParams(uint64 cooldown, uint64 window) external onlyRole(GOVERNOR_ROLE) {
        _setExitParams(cooldown, window);
    }

    // ── Views ───────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IAssuranceVault
    function coverCap() public view returns (uint256) {
        return Math.min(capAbsolute, Math.mulDiv(totalAssets(), capBps, DGT.BPS));
    }

    /// @inheritdoc IAssuranceVault
    function totalLevies() external view returns (uint256) {
        return _totalLevies;
    }

    /// @inheritdoc IAssuranceVault
    function totalCovered() external view returns (uint256) {
        return _totalCovered;
    }

    /// @notice Whether `claimId` has been processed and the amount it was paid.
    function claimOf(bytes32 claimId) external view returns (bool processed, uint256 amount) {
        Claim storage claim = _claims[claimId];
        return (claim.processed, claim.amount);
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IAssuranceVault).interfaceId || super.supportsInterface(interfaceId);
    }

    // ── Internal ────────────────────────────────────────────────────────────────────────

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }

    /// @dev Deposit / mint path (ERC-4626), guarded against reentrancy through token hooks. Rejects
    ///      deposits too small to mint a single share, so dust is never silently donated.
    function _deposit(address caller, address receiver, uint256 assets, uint256 shares) internal override nonReentrant {
        if (shares == 0) revert ZeroShares();
        super._deposit(caller, receiver, assets, shares);
    }

    /// @dev Withdraw / redeem path (ERC-4626), guarded against reentrancy through token hooks.
    function _withdraw(address caller, address receiver, address owner, uint256 assets, uint256 shares)
        internal
        override
        nonReentrant
    {
        super._withdraw(caller, receiver, owner, assets, shares);
    }

    /// @dev Every share movement. Shares leaving an account lower what its exit request covers (to no less
    ///      than 0), so the covered amount never exceeds the balance and a window lets out at most the shares
    ///      held at the request. Arriving shares leave the receiver's request untouched (security review C21).
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && value != 0) {
            Exit storage e = _exits[from];
            uint256 covered = e.shares;
            if (covered != 0) e.shares = covered > value ? covered - value : 0;
        }
        super._update(from, to, value);
    }

    function _setCaps(uint256 capAbsolute_, uint16 capBps_) private {
        if (capBps_ > MAX_CAP_BPS || capAbsolute_ > MAX_CAP_ABSOLUTE) revert InvalidCaps();
        capAbsolute = capAbsolute_;
        capBps = capBps_;
        emit CapsUpdated(capAbsolute_, capBps_);
    }

    function _setExitParams(uint64 cooldown, uint64 window) private {
        if (
            cooldown < MIN_EXIT_COOLDOWN || cooldown > MAX_EXIT_COOLDOWN || window < MIN_EXIT_WINDOW
                || window > MAX_EXIT_WINDOW
        ) revert InvalidExitParams(cooldown, window);
        exitCooldown = cooldown;
        exitWindow = window;
        emit ExitParamsUpdated(cooldown, window);
    }
}
