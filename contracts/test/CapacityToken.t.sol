// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Fixtures} from "./utils/Fixtures.sol";
import {CapacityToken} from "../contracts/exchange/CapacityToken.sol";
import {ICapacityToken, Series} from "../contracts/interfaces/ICapacityToken.sol";
import {DGT} from "../contracts/libraries/DGT.sol";
import {Roles} from "../contracts/libraries/Roles.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC1155} from "@openzeppelin/contracts/token/ERC1155/IERC1155.sol";
import {IERC1155Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ERC1155Holder} from "@openzeppelin/contracts/token/ERC1155/utils/ERC1155Holder.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @dev A contract that cannot receive ERC-1155 units.
contract NonReceiver {}

/// @dev A contract that accepts ERC-1155 units.
contract UnitsReceiver is ERC1155Holder {}

/// @dev A receiver that re-enters the token from its acceptance hook: with MINTER_ROLE it tries to mint
///      again; without, it forwards what it received to `forwardTo`.
contract ReentrantReceiver is ERC1155Holder {
    CapacityToken internal immutable token;
    address public forwardTo;
    bool public mintAgain;

    constructor(CapacityToken token_) {
        token = token_;
    }

    function configure(bool mintAgain_, address forwardTo_) external {
        mintAgain = mintAgain_;
        forwardTo = forwardTo_;
    }

    function onERC1155Received(address, address, uint256 id, uint256 value, bytes memory)
        public
        override
        returns (bytes4)
    {
        if (mintAgain) {
            token.mint(address(this), id, 1);
        } else if (forwardTo != address(0)) {
            token.safeTransferFrom(address(this), forwardTo, id, value, "");
        }
        return this.onERC1155Received.selector;
    }
}

contract CapacityTokenTest is Fixtures {
    address internal minter;
    address internal alice;
    address internal bob;
    address internal stranger;

    function setUp() public override {
        super.setUp();
        minter = makeAddr("minter");
        alice = makeAddr("alice");
        bob = makeAddr("bob");
        stranger = makeAddr("stranger");
        vm.prank(admin);
        token.grantRole(Roles.MINTER_ROLE, minter);
    }

    // ── Constructor and roles ───────────────────────────────────────────────────────────

    function test_constructor_rolesAndBaseURI() public view {
        assertTrue(token.hasRole(token.DEFAULT_ADMIN_ROLE(), admin), "admin");
        assertTrue(token.hasRole(Roles.GOVERNOR_ROLE, admin), "governor");
        assertTrue(token.hasRole(Roles.LISTER_ROLE, admin), "lister wired by fixture");
        assertFalse(token.hasRole(Roles.MINTER_ROLE, admin), "admin is not a minter");
        assertEq(token.LISTER_ROLE(), Roles.LISTER_ROLE, "lister id");
        assertEq(token.MINTER_ROLE(), Roles.MINTER_ROLE, "minter id");
        assertEq(token.GOVERNOR_ROLE(), Roles.GOVERNOR_ROLE, "governor id");
        assertEq(token.baseURI(), BASE_URI, "base uri");
        assertEq(token.seriesCount(), 0, "no series");
    }

    function test_constructor_emitsBaseURI() public {
        vm.expectEmit(false, false, false, true);
        emit CapacityToken.BaseURIUpdated("https://example.invalid/");
        new CapacityToken(admin, "https://example.invalid/");
    }

    function test_constructor_revertsOnZeroAdmin() public {
        vm.expectRevert(CapacityToken.ZeroAddress.selector);
        new CapacityToken(address(0), BASE_URI);
    }

    // ── createSeries ────────────────────────────────────────────────────────────────────

    function test_createSeries_hourStoresTermsAndEmits() public {
        uint64 start = _nextHour();
        bytes32 key = DGT.indexKey(DGT.G2, DGT.EUW, DGT.D2);
        vm.expectEmit(true, true, false, true, address(token));
        emit ICapacityToken.SeriesCreated(1, DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours, key);
        vm.prank(admin);
        uint256 id = token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours);

        assertEq(id, 1, "first id is 1");
        assertEq(token.seriesCount(), 1, "count");
        Series memory s = token.getSeries(id);
        assertEq(uint256(s.grade), DGT.G2, "grade");
        assertEq(uint256(s.region), DGT.EUW, "region");
        assertEq(uint256(s.dataClass), DGT.D2, "class");
        assertEq(uint256(s.window), DGT.W_H, "window");
        assertEq(uint256(s.start), start, "start");
        assertEq(uint256(s.end), start + 1 hours, "end");
        assertEq(uint256(s.lotDTPM), 10_000, "lot dTPM");
        assertEq(uint256(s.minLots), 1, "min lots");
        assertEq(uint256(s.tick), 5_000, "G2 tick");
        assertEq(s.lotDTok, 600_000, "H lot = 10,000 dTPM x 60 min");
        assertEq(s.indexKey, key, "index key");
        assertTrue(token.exists(id), "exists");
        assertEq(token.totalSupply(id), 0, "no supply yet");
        assertEq(token.seriesIdOf(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start), id, "lookup by terms");
    }

    function test_createSeries_everyWindowShape() public {
        uint64 start = _nextHour();
        _assertShape(_createSeries(DGT.G1, DGT.USE, DGT.D3, DGT.W_D, start), 1 days, 10, 5_000, 14_400_000);
        _assertShape(_createSeries(DGT.G3, DGT.EUW, DGT.D1, DGT.W_W, start), 7 days, 5, 1_000, 100_800_000);
        _assertShape(_createSeries(DGT.G4, DGT.TRC, DGT.D0, DGT.W_M, start), 30 days, 1, 1_000, 432_000_000);
        _assertShape(_createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_Q, start), 91 days, 1, 5_000, 1_310_400_000);

        vm.startPrank(admin);
        uint256 m28 = token.createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_M, start, start + 28 days);
        uint256 m31 = token.createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_M, start + 31 days, start + 62 days);
        uint256 q89 = token.createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_Q, start, start + 89 days);
        uint256 q92 = token.createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_Q, start + 89 days, start + 181 days);
        vm.stopPrank();
        assertEq(token.getSeries(m28).lotDTok, 10_000 * 28 * 1440, "28-day month");
        assertEq(token.getSeries(m31).lotDTok, 10_000 * 31 * 1440, "31-day month");
        assertEq(token.getSeries(q89).lotDTok, 10_000 * 89 * 1440, "89-day quarter");
        assertEq(token.getSeries(q92).lotDTok, 10_000 * 92 * 1440, "92-day quarter");
        assertEq(token.seriesCount(), 8, "sequential ids");
    }

    function test_createSeries_tickByGrade() public {
        uint64 start = _nextHour();
        assertEq(uint256(token.getSeries(_createSeries(DGT.G1, DGT.EUW, DGT.D0, DGT.W_H, start)).tick), 5_000, "G1");
        assertEq(uint256(token.getSeries(_createSeries(DGT.G2, DGT.EUW, DGT.D0, DGT.W_H, start)).tick), 5_000, "G2");
        assertEq(uint256(token.getSeries(_createSeries(DGT.G3, DGT.EUW, DGT.D0, DGT.W_H, start)).tick), 1_000, "G3");
        assertEq(uint256(token.getSeries(_createSeries(DGT.G4, DGT.EUW, DGT.D0, DGT.W_H, start)).tick), 1_000, "G4");
    }

    function test_createSeries_revertsForNonLister() public {
        uint64 start = _nextHour();
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.LISTER_ROLE)
        );
        vm.prank(stranger);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours);
    }

    function test_createSeries_revertsOnInvalidTerms() public {
        uint64 start = _nextHour();
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidGrade.selector, uint8(0)));
        token.createSeries(0, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidGrade.selector, uint8(5)));
        token.createSeries(5, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidRegion.selector, uint8(3)));
        token.createSeries(DGT.G2, 3, DGT.D2, DGT.W_H, start, start + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidDataClass.selector, uint8(4)));
        token.createSeries(DGT.G2, DGT.EUW, 4, DGT.W_H, start, start + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidWindow.selector, uint8(5)));
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, 5, start, start + 1 hours);
        vm.stopPrank();
    }

    function test_createSeries_revertsOnWrongWindowLength() public {
        uint64 s = _nextHour();
        vm.startPrank(admin);
        _expectLength(DGT.W_H, s, s + 2 hours);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, s, s + 2 hours);
        _expectLength(DGT.W_H, s, s);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, s, s);
        _expectLength(DGT.W_H, s, s - 1);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, s, s - 1);
        _expectLength(DGT.W_D, s, s + 1 days + 1);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_D, s, s + 1 days + 1);
        _expectLength(DGT.W_W, s, s + 6 days);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_W, s, s + 6 days);
        _expectLength(DGT.W_M, s, s + 27 days);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, s, s + 27 days);
        _expectLength(DGT.W_M, s, s + 32 days);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, s, s + 32 days);
        _expectLength(DGT.W_M, s, s + 30 days + 12 hours);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, s, s + 30 days + 12 hours);
        _expectLength(DGT.W_Q, s, s + 88 days);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_Q, s, s + 88 days);
        _expectLength(DGT.W_Q, s, s + 93 days);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_Q, s, s + 93 days);
        vm.stopPrank();
    }

    function test_createSeries_revertsWhenStartNotInFuture() public {
        uint64 nowTs = uint64(block.timestamp);
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.StartInPast.selector, nowTs));
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, nowTs, nowTs + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.StartInPast.selector, nowTs - 1 hours));
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, nowTs - 1 hours, nowTs);
        // one second ahead is accepted
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, nowTs + 1, nowTs + 1 + 1 hours);
        vm.stopPrank();
    }

    function test_createSeries_revertsOnDuplicateTerms() public {
        uint64 start = _nextHour();
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start);
        vm.expectRevert(abi.encodeWithSelector(CapacityToken.DuplicateSeries.selector, id));
        vm.prank(admin);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start, start + 1 hours);

        // a month of a different length from the same start is still the same instrument (same ticker)
        uint256 m = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, start);
        vm.expectRevert(abi.encodeWithSelector(CapacityToken.DuplicateSeries.selector, m));
        vm.prank(admin);
        token.createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_M, start, start + 31 days);

        // any other term differs ⇒ a new series
        _createSeries(DGT.G3, DGT.EUW, DGT.D2, DGT.W_H, start);
        _createSeries(DGT.G2, DGT.USE, DGT.D2, DGT.W_H, start);
        _createSeries(DGT.G2, DGT.EUW, DGT.D3, DGT.W_H, start);
        _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_D, start);
        _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, start + 1 hours);
        assertEq(token.seriesCount(), 7, "count");
        assertEq(token.seriesIdOf(DGT.G1, DGT.EUW, DGT.D2, DGT.W_H, start), 0, "unknown terms resolve to 0");
    }

    /// @notice createSeries accepts exactly the rulebook terms and windows, in the documented check order.
    function testFuzz_createSeries_validation(
        uint8 grade,
        uint8 region,
        uint8 dataClass,
        uint8 window,
        uint32 startOffset,
        uint8 lenChoice,
        uint32 lenNoise
    ) public {
        grade = uint8(bound(grade, 0, 5));
        region = uint8(bound(region, 0, 3));
        dataClass = uint8(bound(dataClass, 0, 4));
        window = uint8(bound(window, 0, 5));
        uint64 start = uint64(block.timestamp) + uint64(bound(startOffset, 0, 365 days));
        uint64 len = _pickLength(lenChoice, lenNoise);
        uint64 end = start + len;

        bytes memory expectedError;
        if (grade < DGT.G1 || grade > DGT.G4) {
            expectedError = abi.encodeWithSelector(DGT.InvalidGrade.selector, grade);
        } else if (region >= DGT.REGION_COUNT) {
            expectedError = abi.encodeWithSelector(DGT.InvalidRegion.selector, region);
        } else if (dataClass > DGT.D3) {
            expectedError = abi.encodeWithSelector(DGT.InvalidDataClass.selector, dataClass);
        } else if (window > DGT.W_Q) {
            expectedError = abi.encodeWithSelector(DGT.InvalidWindow.selector, window);
        } else if (!_lengthOk(window, len)) {
            expectedError = abi.encodeWithSelector(DGT.InvalidWindowLength.selector, window, start, end);
        } else if (start <= block.timestamp) {
            expectedError = abi.encodeWithSelector(ICapacityToken.StartInPast.selector, start);
        }

        if (expectedError.length != 0) vm.expectRevert(expectedError);
        vm.prank(admin);
        uint256 id = token.createSeries(grade, region, dataClass, window, start, end);
        if (expectedError.length == 0) {
            Series memory s = token.getSeries(id);
            assertEq(s.lotDTok, 10_000 * (uint256(len) / 60), "lotDTok");
            assertEq(uint256(s.minLots), window == DGT.W_D ? 10 : window == DGT.W_W ? 5 : 1, "minLots");
            assertEq(uint256(s.tick), grade <= DGT.G2 ? 5_000 : 1_000, "tick");
            assertEq(s.indexKey, DGT.indexKey(grade, region, dataClass), "key");
        } else {
            assertEq(token.seriesCount(), 0, "nothing listed");
        }
    }

    // ── getSeries / exists ──────────────────────────────────────────────────────────────

    function test_getSeries_revertsForUnknownIds() public {
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 0));
        token.getSeries(0);
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, id + 1));
        token.getSeries(id + 1);
    }

    function test_exists_isListingNotSupply() public {
        assertFalse(token.exists(0), "id 0");
        assertFalse(token.exists(1), "not yet listed");
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        assertTrue(token.exists(id), "listed, zero supply");
        vm.prank(minter);
        token.mint(alice, id, 3);
        vm.prank(minter);
        token.burn(alice, id, 3);
        assertTrue(token.exists(id), "still exists after full burn");
        assertFalse(token.exists(id + 1), "next id");
    }

    // ── mint / burn ─────────────────────────────────────────────────────────────────────

    function test_mint_creditsHolderAndSupply() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.expectEmit(true, true, true, true, address(token));
        emit IERC1155.TransferSingle(minter, address(0), alice, id, 25);
        vm.prank(minter);
        token.mint(alice, id, 25);
        assertEq(token.balanceOf(alice, id), 25, "balance");
        assertEq(token.totalSupply(id), 25, "supply");
        assertEq(token.totalSupply(), 25, "supply across ids");
    }

    function test_mint_revertsForNonMinter() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, admin, Roles.MINTER_ROLE)
        );
        vm.prank(admin);
        token.mint(alice, id, 1);
    }

    function test_mint_revertsForUnknownSeries() public {
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, 1));
        vm.prank(minter);
        token.mint(alice, 1, 1);
    }

    function test_mint_respectsReceiverChecks() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        NonReceiver plain = new NonReceiver();
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InvalidReceiver.selector, address(plain)));
        vm.prank(minter);
        token.mint(address(plain), id, 1);

        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InvalidReceiver.selector, address(0)));
        vm.prank(minter);
        token.mint(address(0), id, 1);

        UnitsReceiver holder = new UnitsReceiver();
        vm.prank(minter);
        token.mint(address(holder), id, 4);
        assertEq(token.balanceOf(address(holder), id), 4, "contract holder");
    }

    function test_mint_reentryFromReceiverHookIsBlocked() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        ReentrantReceiver r = new ReentrantReceiver(token);
        vm.prank(admin);
        token.grantRole(Roles.MINTER_ROLE, address(r)); // only the guard can stop it now
        r.configure(true, address(0));
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        vm.prank(minter);
        token.mint(address(r), id, 5);
        assertEq(token.totalSupply(id), 0, "nothing minted");
    }

    function test_mint_receiverMayForwardUnitsFromItsHook() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        ReentrantReceiver r = new ReentrantReceiver(token);
        r.configure(false, bob);
        vm.prank(minter);
        token.mint(address(r), id, 5);
        assertEq(token.balanceOf(bob, id), 5, "forwarded inside the hook");
        assertEq(token.balanceOf(address(r), id), 0, "receiver keeps nothing");
        assertEq(token.totalSupply(id), 5, "supply");
    }

    function test_burn_withoutApproval() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.prank(minter);
        token.mint(alice, id, 10);
        assertFalse(token.isApprovedForAll(alice, minter), "no approval");

        vm.expectEmit(true, true, true, true, address(token));
        emit IERC1155.TransferSingle(minter, alice, address(0), id, 4);
        vm.prank(minter);
        token.burn(alice, id, 4);
        assertEq(token.balanceOf(alice, id), 6, "balance");
        assertEq(token.totalSupply(id), 6, "supply");
    }

    function test_burn_revertsBeyondBalance() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.prank(minter);
        token.mint(alice, id, 2);
        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155InsufficientBalance.selector, alice, 2, 3, id));
        vm.prank(minter);
        token.burn(alice, id, 3);
    }

    function test_burn_revertsForNonMinterAndUnknownSeries() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.prank(minter);
        token.mint(alice, id, 2);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, Roles.MINTER_ROLE)
        );
        vm.prank(alice);
        token.burn(alice, id, 1);
        vm.expectRevert(abi.encodeWithSelector(ICapacityToken.UnknownSeries.selector, id + 1));
        vm.prank(minter);
        token.burn(alice, id + 1, 1);
    }

    function test_revokedMinterCannotMint() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.prank(admin);
        token.revokeRole(Roles.MINTER_ROLE, minter);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, minter, Roles.MINTER_ROLE)
        );
        vm.prank(minter);
        token.mint(alice, id, 1);
    }

    // ── Holder transfers ────────────────────────────────────────────────────────────────

    function test_holdersTransferFreely_supplyUnchanged() public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        vm.prank(minter);
        token.mint(alice, id, 10);

        vm.prank(alice);
        token.safeTransferFrom(alice, bob, id, 3, "");
        assertEq(token.balanceOf(alice, id), 7, "alice");
        assertEq(token.balanceOf(bob, id), 3, "bob");
        assertEq(token.totalSupply(id), 10, "supply unchanged");

        vm.expectRevert(abi.encodeWithSelector(IERC1155Errors.ERC1155MissingApprovalForAll.selector, stranger, alice));
        vm.prank(stranger);
        token.safeTransferFrom(alice, stranger, id, 1, "");

        vm.prank(alice);
        token.setApprovalForAll(stranger, true);
        vm.prank(stranger);
        token.safeTransferFrom(alice, stranger, id, 1, "");
        assertEq(token.balanceOf(stranger, id), 1, "approved operator");
    }

    /// @notice Supply always equals the sum of balances across random mints, burns and transfers.
    function testFuzz_supplyTracksBalances(uint64[6] memory amounts, uint8[6] memory ops) public {
        uint256 id = _createSeries(DGT.G2, DGT.EUW, DGT.D2, DGT.W_H, _nextHour());
        address[3] memory holders = [alice, bob, stranger];
        uint256 minted;
        uint256 burned;
        for (uint256 i = 0; i < amounts.length; ++i) {
            address who = holders[ops[i] % 3];
            uint256 amount = bound(amounts[i], 0, 1_000_000);
            uint8 op = (ops[i] / 3) % 3;
            if (op == 0) {
                vm.prank(minter);
                token.mint(who, id, amount);
                minted += amount;
            } else if (op == 1) {
                uint256 b = token.balanceOf(who, id);
                uint256 amt = b == 0 ? 0 : amount % (b + 1);
                vm.prank(minter);
                token.burn(who, id, amt);
                burned += amt;
            } else {
                address to = holders[(uint256(ops[i]) + 1) % 3];
                uint256 b = token.balanceOf(who, id);
                uint256 amt = b == 0 ? 0 : amount % (b + 1);
                vm.prank(who);
                token.safeTransferFrom(who, to, id, amt, "");
            }
        }
        uint256 sum = token.balanceOf(alice, id) + token.balanceOf(bob, id) + token.balanceOf(stranger, id);
        assertEq(token.totalSupply(id), sum, "supply == sum of balances");
        assertEq(token.totalSupply(id), minted - burned, "supply == minted - burned");
    }

    // ── Metadata and ERC-165 ────────────────────────────────────────────────────────────

    function test_uri_isBasePlusDecimalId() public {
        assertEq(token.uri(1), "tne://series/1");
        assertEq(token.uri(1234567), "tne://series/1234567");
        vm.expectEmit(false, false, false, true, address(token));
        emit CapacityToken.BaseURIUpdated("https://meta.example.invalid/dgt/");
        vm.prank(admin);
        token.setBaseURI("https://meta.example.invalid/dgt/");
        assertEq(token.uri(42), "https://meta.example.invalid/dgt/42");
        assertEq(token.baseURI(), "https://meta.example.invalid/dgt/");
    }

    function test_setBaseURI_revertsForNonGovernor() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, stranger, Roles.GOVERNOR_ROLE)
        );
        vm.prank(stranger);
        token.setBaseURI("x");
    }

    function test_supportsInterface() public view {
        assertTrue(token.supportsInterface(0x01ffc9a7), "ERC-165");
        assertTrue(token.supportsInterface(0xd9b67a26), "ERC-1155");
        assertTrue(token.supportsInterface(0x0e89341c), "ERC-1155 metadata URI");
        assertTrue(token.supportsInterface(type(IAccessControl).interfaceId), "AccessControl");
        assertTrue(token.supportsInterface(type(ICapacityToken).interfaceId), "ICapacityToken");
        assertFalse(token.supportsInterface(0xffffffff), "invalid id");
        assertFalse(token.supportsInterface(0x12345678), "unknown id");
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────────────

    function _assertShape(uint256 id, uint64 len, uint32 minLots, uint64 tick, uint256 lotDTok) internal view {
        Series memory s = token.getSeries(id);
        assertEq(uint256(s.end - s.start), len, "length");
        assertEq(uint256(s.minLots), minLots, "min lots");
        assertEq(uint256(s.tick), tick, "tick");
        assertEq(s.lotDTok, lotDTok, "lot dTok");
        assertEq(uint256(s.lotDTPM), 10_000, "lot dTPM");
    }

    function _expectLength(uint8 window, uint64 start, uint64 end) internal {
        vm.expectRevert(abi.encodeWithSelector(DGT.InvalidWindowLength.selector, window, start, end));
    }

    function _pickLength(uint8 choice, uint32 noise) internal pure returns (uint64) {
        uint64[9] memory lengths =
            [uint64(1 hours), 1 days, 7 days, 28 days, 30 days, 31 days, 89 days, 92 days, 0];
        uint64 len = lengths[choice % 9];
        if (choice % 9 == 8) return uint64(bound(noise, 1, 100 days));
        if (choice >= 128) return len + uint64(bound(noise, 1, 2 days)); // perturbed: mostly invalid
        return len;
    }

    function _lengthOk(uint8 window, uint64 len) internal pure returns (bool) {
        if (window == DGT.W_H) return len == 1 hours;
        if (window == DGT.W_D) return len == 1 days;
        if (window == DGT.W_W) return len == 7 days;
        if (window == DGT.W_M) return len >= 28 days && len <= 31 days && len % 1 days == 0;
        if (window == DGT.W_Q) return len >= 89 days && len <= 92 days && len % 1 days == 0;
        return false;
    }
}
