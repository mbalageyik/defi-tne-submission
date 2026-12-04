// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {BlocklistUSDC} from "./CapacityExchange.t.sol";
import {CommitmentDesk} from "../contracts/desk/CommitmentDesk.sol";
import {ICommitmentDesk, SaleMode, SliceState} from "../contracts/interfaces/ICommitmentDesk.sol";
import {DGT} from "../contracts/libraries/DGT.sol";

/// @notice Shared slice helpers for the desk regression suites.
abstract contract DeskRegressionBase is Fixtures {
    uint128 internal constant FACE = 100_000e6;
    uint128 internal constant BILLING = 20_000e6;
    uint128 internal constant BEST_ALT = 9_000e6;
    uint128 internal constant ASK = 50_000e6;
    bytes32 internal constant LETTER = keccak256("letter");
    bytes32 internal constant EXEC = keccak256("exec");

    address internal seller;
    address internal buyer;
    address internal attacker;
    uint64 internal transferBy;

    function setUp() public virtual override {
        super.setUp();
        seller = makeAddr("seller");
        buyer = makeAddr("buyer");
        attacker = makeAddr("attacker");
        transferBy = uint64(block.timestamp) + 60 days;
    }

    function _listed() internal returns (uint256 id) {
        id = _prepareSlice(seller, FACE, BILLING, BEST_ALT);
        _listSlice(id, ASK, SaleMode.Desk, transferBy);
    }

    function _requested() internal returns (uint256 id) {
        id = _listed();
        _matchSliceAs(buyer, id);
        vm.prank(admin);
        desk.requestConsent(id, LETTER);
    }

    function _executed() internal returns (uint256 id) {
        id = _requested();
        desk.submitConsent(id, true, transferBy, _signConsent(id, true, transferBy));
        desk.confirmExecution(id, EXEC, _signExecution(id, EXEC));
    }
}

/// @notice Regression tests for the security review of CommitmentDesk (findings 9, 11, 12, 13).
contract SecurityRegressionsDeskTest is DeskRegressionBase {
    // ── Finding 9: a match ordered first cannot turn the seller's delisting into a bond payment ──────────

    function test_F9_delistingAfterAFrontRunMatchReverts() public {
        uint256 id = _listed();
        uint256 bond = desk.listingBond();
        _matchSliceAs(attacker, id); // ordered before the seller's pending withdraw
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, id, SliceState.Matched));
        vm.prank(seller);
        desk.withdraw(id);
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Matched), "still matched");
        assertEq(usdc.balanceOf(address(desk)), uint256(ASK) + bond, "the desk still holds escrow and bond");
        assertEq(usdc.balanceOf(seller), 0, "seller balance unchanged");
        assertEq(usdc.balanceOf(attacker), 0, "the matcher got nothing");
    }

    function test_F9_backingOutOfAMatchIsItsOwnCall() public {
        uint256 id = _listed();
        uint256 bond = desk.listingBond();
        _matchSliceAs(buyer, id);
        vm.prank(seller);
        desk.withdrawAfterMatch(id);
        assertEq(usdc.balanceOf(buyer), uint256(ASK) + bond, "buyer refunded and paid the bond");
        uint256 listed = _listed();
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.InvalidState.selector, listed, SliceState.Listed));
        vm.prank(seller);
        desk.withdrawAfterMatch(listed);
        vm.prank(seller);
        desk.withdraw(listed);
        assertEq(usdc.balanceOf(seller), bond, "delisting returns the bond");
    }

    // ── Finding 11: the governor cannot sign for a slice already in flight ────────────────────────────────

    function test_F11_rotatedAuthorityCannotApproveAnInFlightSlice() public {
        uint256 id = _requested();
        (address govKey, uint256 govPk) = makeAddrAndKey("governorKey");
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, govKey);
        bytes memory sig = signDigest(govPk, desk.consentDigest(id, true, transferBy));
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.submitConsent(id, true, transferBy, sig);
        assertEq(desk.sliceAuthority(id), consentAuthority, "the recorded authority does not move");
        // governance can only abort: the slice is expired at once and the buyer refunded
        desk.expire(id);
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded");
        assertEq(usdc.balanceOf(seller), desk.listingBond(), "bond back to the seller");
    }

    function test_F11_removalBlocksAndRestoringTheSameKeyReopens() public {
        uint256 id = _requested();
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, address(0));
        bytes memory sig = _signConsent(id, true, transferBy);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.submitConsent(id, true, transferBy, sig);
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, consentAuthority); // the same key again
        desk.submitConsent(id, true, transferBy, sig);
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Consented), "consented");
    }

    // ── Finding 12: no match on a slice that can never progress; transferBy is bounded ────────────────────

    function test_F12_noMatchWithoutTheListingAuthority() public {
        uint256 id = _listed();
        vm.prank(admin);
        desk.setConsentAuthority(INSTRUMENT_PTU, address(0));
        vm.prank(admin);
        desk.setKyb(buyer, true);
        _fund(buyer, ASK);
        vm.startPrank(buyer);
        usdc.approve(address(desk), ASK);
        vm.expectRevert(abi.encodeWithSelector(ICommitmentDesk.UnknownAuthority.selector, INSTRUMENT_PTU));
        desk.matchSlice(id);
        vm.stopPrank();
        // an orphaned listing is expired at once, bond back to the seller
        desk.expire(id);
        assertEq(usdc.balanceOf(seller), desk.listingBond(), "bond back");
    }

    function test_F12_noMatchWhileTheSellersKybIsRevoked() public {
        uint256 id = _listed();
        vm.startPrank(admin);
        desk.setKyb(seller, false);
        desk.setKyb(buyer, true);
        vm.stopPrank();
        _fund(buyer, ASK);
        vm.startPrank(buyer);
        usdc.approve(address(desk), ASK);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.KybRequired.selector, seller));
        desk.matchSlice(id);
        vm.stopPrank();
    }

    function test_F12_transferByIsAtMostSixMonthsOut() public {
        uint256 id = _prepareSlice(seller, FACE, BILLING, BEST_ALT);
        uint256 bond = desk.listingBond();
        _fund(seller, bond);
        vm.prank(seller);
        usdc.approve(address(desk), bond);
        uint64 latest = uint64(block.timestamp) + desk.MAX_TRANSFER_WINDOW();
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.TransferByTooLate.selector, latest + 1, latest));
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, latest + 1);
        vm.prank(seller);
        desk.list(id, ASK, SaleMode.Desk, latest);
    }

    // ── Finding 13: the stolen-inventory floor uses only a fresh official value and can be tuned ─────────

    function test_F13_floorAppliesOnlyToAFreshOfficialValue() public {
        _officialViaSlices(500_000); // official 0.5 per face
        uint256 id = _prepareSlice(seller, FACE, BILLING, BEST_ALT);
        uint256 bond = desk.listingBond();
        _fund(seller, bond);
        vm.prank(seller);
        usdc.approve(address(desk), bond);
        uint64 by = uint64(block.timestamp) + 30 days;
        vm.expectRevert(
            abi.encodeWithSelector(ICommitmentDesk.BelowStolenInventoryFloor.selector, uint256(150_000), uint256(500_000))
        );
        vm.prank(seller);
        desk.list(id, 15_000e6, SaleMode.Desk, by);
        (, uint64 maxAge) = desk.stolenInventoryFloor();
        vm.warp(block.timestamp + maxAge + 1 hours); // no sufficient period since: the reference is stale
        _publishPending(DGT.sliceIndexKey(INSTRUMENT_PTU));
        by = uint64(block.timestamp) + 30 days;
        vm.prank(seller);
        desk.list(id, 15_000e6, SaleMode.Desk, by);
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Listed), "listed against a stale reference");
    }

    function test_F13_governanceCanSwitchTheFloorOff() public {
        _officialViaSlices(500_000);
        vm.expectEmit(false, false, false, true, address(desk));
        emit CommitmentDesk.StolenInventoryFloorUpdated(0, 90 days);
        vm.prank(admin);
        desk.setStolenInventoryFloor(0, 90 days);
        uint256 id = _prepareSlice(seller, FACE, BILLING, BEST_ALT);
        _listSlice(id, 15_000e6, SaleMode.Desk, uint64(block.timestamp) + 30 days);
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Listed), "listed with the floor off");
    }

    function test_F13_floorParamsAreBounded() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.InvalidFloorParams.selector, uint16(4_001), uint64(90 days)));
        desk.setStolenInventoryFloor(4_001, 90 days);
        vm.expectRevert(abi.encodeWithSelector(CommitmentDesk.InvalidFloorParams.selector, uint16(4_000), uint64(1 hours)));
        desk.setStolenInventoryFloor(4_000, 1 hours);
        vm.stopPrank();
        vm.expectRevert();
        vm.prank(seller);
        desk.setStolenInventoryFloor(0, 90 days);
    }

    /// @dev Five $10-face slices to five buyers settled in one index period: a SUFFICIENT slice point.
    function _officialViaSlices(uint64 pricePerFace) internal {
        uint128 face = 10e6;
        uint128 ask = uint128(uint256(face) * pricePerFace / 1e6);
        for (uint256 i = 0; i < 5; ++i) {
            address s = makeAddr(string.concat("tiny seller ", vm.toString(i)));
            address b = makeAddr(string.concat("tiny buyer ", vm.toString(i)));
            uint256 id = _prepareSlice(s, face, 0, 0);
            _listSlice(id, ask, SaleMode.Desk, uint64(block.timestamp) + 30 days);
            _matchSliceAs(b, id);
            vm.prank(admin);
            desk.requestConsent(id, LETTER);
            uint64 deadline = uint64(block.timestamp) + 1 days;
            desk.submitConsent(id, true, deadline, _signConsent(id, true, deadline));
            desk.confirmExecution(id, EXEC, _signExecution(id, EXEC));
            desk.settle(id);
        }
        _warpToNextPeriod();
        _publishPending(DGT.sliceIndexKey(INSTRUMENT_PTU));
        assertEq(uint256(index.latest(DGT.sliceIndexKey(INSTRUMENT_PTU)).value), pricePerFace, "official value");
    }
}

/// @notice Finding 10: a blocklisted party can no longer freeze the other party's money.
contract SecurityRegressionsDeskBlocklistTest is DeskRegressionBase {
    function _deployUsdc() internal override {
        vm.prank(admin);
        usdc = new BlocklistUSDC();
    }

    function _block(address account, bool blocked) internal {
        BlocklistUSDC(address(usdc)).setBlocked(account, blocked);
    }

    function test_F10_refusalRefundsTheBuyerWhenTheSellerIsBlocked() public {
        uint256 id = _requested();
        uint256 bond = desk.listingBond();
        _block(seller, true);
        bytes memory sig = _signConsent(id, false, transferBy);
        vm.expectEmit(true, false, false, true, address(desk));
        emit CommitmentDesk.PaymentHeld(seller, bond);
        desk.submitConsent(id, false, transferBy, sig);
        assertEq(usdc.balanceOf(buyer), ASK, "buyer refunded in full");
        assertEq(desk.claimable(seller), bond, "the bond waits for the seller");
        assertEq(usdc.balanceOf(address(desk)), bond, "desk holds only what is claimable");
        // the blocklist still applies to the claim itself; once lifted the seller collects
        vm.expectRevert(abi.encodeWithSelector(BlocklistUSDC.Blocked.selector, seller));
        vm.prank(seller);
        desk.claim();
        _block(seller, false);
        vm.prank(seller);
        desk.claim();
        assertEq(usdc.balanceOf(seller), bond, "claimed");
        assertEq(usdc.balanceOf(address(desk)), 0, "desk holds nothing");
        vm.expectRevert(ICommitmentDesk.ZeroValue.selector);
        vm.prank(seller);
        desk.claim();
    }

    function test_F10_settleCompletesWhenTheSellerIsBlocked() public {
        uint256 id = _executed();
        uint256 bond = desk.listingBond();
        _block(seller, true);
        desk.settle(id);
        assertEq(desk.ownerOf(id), buyer, "the title reaches the buyer");
        assertEq(usdc.balanceOf(treasury), 5_000e6, "treasury paid its 10%");
        assertEq(desk.claimable(seller), 45_000e6 + bond, "the seller's proceeds and bond wait for it");
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Printed), "printed");
    }

    function test_F10_sellerExitsWhenTheBuyerIsBlocked() public {
        uint256 id = _listed();
        uint256 bond = desk.listingBond();
        _matchSliceAs(buyer, id);
        _block(buyer, true);
        vm.prank(seller);
        desk.withdrawAfterMatch(id);
        assertEq(desk.claimable(buyer), uint256(ASK) + bond, "refund and bond wait for the buyer");
        assertEq(uint256(desk.getSlice(id).state), uint256(SliceState.Withdrawn), "withdrawn");
        // and the reverse direction: a listing of a blocked seller still ends
        uint256 other = _listed();
        _block(seller, true);
        vm.prank(seller);
        desk.withdraw(other);
        assertEq(desk.claimable(seller), bond, "bond waits for the seller");
    }
}
