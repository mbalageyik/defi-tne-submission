// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title DGT — rulebook constants and pure math for T&E Graded Throughput (doc 04 §2–§6).
/// @notice Units used everywhere in the protocol:
///  - settlement token amounts: token base units (USDC = 6 decimals)
///  - price: settlement-token base units per 1,000,000 dTok ("$/M dTok"; 3_000_000 = $3.00 / M dTok)
///  - lot: 10,000 dTPM sustained for the whole delivery window ⇒ lotDTok = 10,000 × window minutes
///  - notional = price × lots × lotDTok / 1e6   (H-window lot at $3.00 = $1.80; M-window lot = $1,296)
library DGT {
    // ── Grades (lower number = higher grade; a G2-qualified endpoint may deliver G2, G3, G4) ──
    uint8 internal constant G1 = 1;
    uint8 internal constant G2 = 2;
    uint8 internal constant G3 = 3;
    uint8 internal constant G4 = 4;

    // ── Hubs (delivery points) ──
    uint8 internal constant USE = 0; // US East
    uint8 internal constant EUW = 1; // EU West (EEA + CH)
    uint8 internal constant TRC = 2; // Türkiye (segregated book; production settles in a TRY token)
    uint8 internal constant REGION_COUNT = 3;

    // ── Data classes (higher number = stricter; D3 delivers against D2 at par, not the reverse) ──
    uint8 internal constant D0 = 0; // Open
    uint8 internal constant D1 = 1; // No-Train
    uint8 internal constant D2 = 2; // Zero data retention
    uint8 internal constant D3 = 3; // ZDR + resident + certified

    // ── Delivery windows ──
    uint8 internal constant W_H = 0; // hour   (60 min)
    uint8 internal constant W_D = 1; // day    (1,440 min)
    uint8 internal constant W_W = 2; // week   (10,080 min)
    uint8 internal constant W_M = 3; // month  (28–31 days)
    uint8 internal constant W_Q = 4; // quarter (89–92 days)

    uint32 internal constant LOT_DTPM = 10_000;
    uint256 internal constant BPS = 10_000;
    uint256 internal constant PRICE_SCALE = 1_000_000;

    error InvalidGrade(uint8 grade);
    error InvalidRegion(uint8 region);
    error InvalidDataClass(uint8 dataClass);
    error InvalidWindow(uint8 window);
    error InvalidWindowLength(uint8 window, uint64 start, uint64 end);

    function validateTerms(uint8 grade, uint8 region, uint8 dataClass, uint8 window) internal pure {
        if (grade < G1 || grade > G4) revert InvalidGrade(grade);
        if (region >= REGION_COUNT) revert InvalidRegion(region);
        if (dataClass > D3) revert InvalidDataClass(dataClass);
        if (window > W_Q) revert InvalidWindow(window);
    }

    /// @notice Minimum price increment: $0.005/M dTok for G1–G2, $0.001/M dTok for G3–G4 (6-decimal token).
    function tick(uint8 grade) internal pure returns (uint64) {
        return grade <= G2 ? 5_000 : 1_000;
    }

    /// @notice Per-order minimum lots: 10 (D), 5 (W), 1 (H, M, Q). A granularity rule, not an account minimum.
    function minLots(uint8 window) internal pure returns (uint32) {
        if (window == W_D) return 10;
        if (window == W_W) return 5;
        return 1;
    }

    function checkWindowLength(uint8 window, uint64 start, uint64 end) internal pure {
        if (end <= start) revert InvalidWindowLength(window, start, end);
        uint64 len = end - start;
        bool ok;
        if (window == W_H) ok = len == 1 hours;
        else if (window == W_D) ok = len == 1 days;
        else if (window == W_W) ok = len == 7 days;
        else if (window == W_M) ok = len >= 28 days && len <= 31 days && len % 1 days == 0;
        else if (window == W_Q) ok = len >= 89 days && len <= 92 days && len % 1 days == 0;
        if (!ok) revert InvalidWindowLength(window, start, end);
    }

    /// @notice dTok delivered by one lot over [start, end): 10,000 dTPM × whole minutes.
    function lotDTok(uint64 start, uint64 end) internal pure returns (uint256) {
        return uint256(LOT_DTPM) * (uint256(end - start) / 60);
    }

    /// @notice Settlement-token amount for `lots` lots at `price` ($/M dTok).
    function notional(uint256 price, uint256 lots, uint256 lotDTok_) internal pure returns (uint256) {
        return (price * lots * lotDTok_) / PRICE_SCALE;
    }

    /// @notice Volume-weighted contract price of a position ($/M dTok) from its notional.
    function vwap(uint256 notional_, uint256 lots, uint256 lotDTok_) internal pure returns (uint256) {
        if (lots == 0) return 0;
        return (notional_ * PRICE_SCALE) / (lots * lotDTok_);
    }

    /// @notice Index key of a DGT contract family (window-independent; price is per M dTok).
    function indexKey(uint8 grade, uint8 region, uint8 dataClass) internal pure returns (bytes32) {
        return keccak256(abi.encode("DGT", grade, region, dataClass));
    }

    /// @notice Index key of a commitment-slice instrument family (price = settlement units per 1.000000 of face value).
    function sliceIndexKey(bytes32 instrument) internal pure returns (bytes32) {
        return keccak256(abi.encode("SLICE", instrument));
    }

    /// @notice Imbalance settlement, doc 04 §6.2.
    ///         A  = max(alpha · P_spot, A_floor)
    ///         IP = max(0, P_spot − P_k) + A
    ///         Pay = S / 1e6 · IP           (seller → buyers)
    /// @param shortfallDTok S = max(S_traffic, S_avail) in dTok
    /// @param contractPrice P_k, the seller's volume-weighted contract price ($/M dTok)
    /// @param spotPrice     P_spot at settlement ($/M dTok)
    function imbalance(
        uint256 shortfallDTok,
        uint256 contractPrice,
        uint256 spotPrice,
        uint256 alphaBps,
        uint256 adderFloor
    ) internal pure returns (uint256 pay, uint256 adder, uint256 imbalancePrice) {
        adder = (spotPrice * alphaBps) / BPS;
        if (adder < adderFloor) adder = adderFloor;
        imbalancePrice = (spotPrice > contractPrice ? spotPrice - contractPrice : 0) + adder;
        pay = (shortfallDTok * imbalancePrice) / PRICE_SCALE;
    }

    function bps(uint256 amount, uint256 rateBps) internal pure returns (uint256) {
        return (amount * rateBps) / BPS;
    }
}
