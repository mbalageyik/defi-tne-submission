// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ExchangeParams} from "../../interfaces/ICapacityExchange.sol";
import {DGT} from "../../libraries/DGT.sol";

/// @title SettlementMath — the arithmetic of one seller's settlement (SPEC §4.3), without side effects.
/// @notice Mirrors `previewSettlement` in @tne/sdk (dgt.ts). Everything is floored integer arithmetic in
///         settlement-token base units, dTok, $/M dTok and bps:
///         - delivered    = notional × d / 1e4                  refund = notional − delivered
///         - sellerFee    = delivered × primarySellerFeeBps / 1e4, of which levy = delivered × levyBps / 1e4
///         - sellerPayout = delivered − sellerFee
///         - shortfall    = lots × lotDTok × (1e4 − d) / 1e4    (dTok not delivered)
///         - imbalance    = DGT.imbalance(shortfall, VWAP(notional, lots, lotDTok), spot, alpha, A_floor).pay
///         - slashed      = min(imbalance, collateral)
///         The vault's share, min(imbalance − slashed, cover cap, idle fund), is decided by the vault itself.
/// @dev Identities the exchange relies on, for d ≤ 1e4 and levyBps ≤ primarySellerFeeBps ≤ 1e4:
///      sellerPayout + sellerFee + refund == notional, levy ≤ sellerFee, slashed ≤ imbalance and
///      slashed ≤ collateral.
library SettlementMath {
    /// @notice One seller's position in a series and its delivery outcome.
    struct Inputs {
        uint256 notional; // position notional (buyer cash escrowed for this seller)
        uint256 lots; // position lots
        uint256 lotDTok; // dTok per lot of the series
        uint256 deliveredBps; // d, the delivered share in bps (≤ 10,000)
        uint256 spotPrice; // P_spot, $/M dTok
        uint256 collateral; // the seller's deposited collateral
    }

    struct Outcome {
        uint256 delivered;
        uint256 refund;
        uint256 sellerFee;
        uint256 levy;
        uint256 sellerPayout;
        uint256 shortfallDTok;
        uint256 imbalance;
        uint256 slashed;
    }

    /// @param p rulebook parameters in force at settlement
    /// @param i the position and its delivery outcome
    function assess(ExchangeParams memory p, Inputs memory i) internal pure returns (Outcome memory o) {
        o.delivered = (i.notional * i.deliveredBps) / DGT.BPS;
        o.refund = i.notional - o.delivered;
        o.sellerFee = DGT.bps(o.delivered, p.primarySellerFeeBps);
        o.levy = DGT.bps(o.delivered, p.levyBps);
        o.sellerPayout = o.delivered - o.sellerFee;
        o.shortfallDTok = (i.lots * i.lotDTok * (DGT.BPS - i.deliveredBps)) / DGT.BPS;
        (o.imbalance,,) = DGT.imbalance(
            o.shortfallDTok, DGT.vwap(i.notional, i.lots, i.lotDTok), i.spotPrice, p.adderAlphaBps, p.adderFloor
        );
        o.slashed = o.imbalance < i.collateral ? o.imbalance : i.collateral;
    }
}
