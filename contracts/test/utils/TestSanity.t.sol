// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "./Test.sol";
import {DGT} from "../../contracts/libraries/DGT.sol";

contract Emitter {
    event Ping(uint256 indexed a, uint256 b);
    error Nope(uint256 x);

    function ping(uint256 a, uint256 b) external {
        emit Ping(a, b);
    }

    function nope(uint256 x) external pure {
        revert Nope(x);
    }
}

/// @notice Proves the cheatcodes the suite relies on work under Hardhat 3, and pins DGT math.
contract TestSanityTest is Test {
    event Ping(uint256 indexed a, uint256 b);

    Emitter internal e;

    function setUp() public {
        e = new Emitter();
    }

    function test_cheatcodes() public {
        vm.warp(1_000_000);
        assertEq(block.timestamp, 1_000_000, "warp");
        (address alice, uint256 pk) = makeAddrAndKey("alice");
        bytes32 digest = keccak256("hello");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        assertEq(ecrecover(digest, v, r, s), alice, "sign/recover");
        vm.expectRevert(abi.encodeWithSelector(Emitter.Nope.selector, 7));
        e.nope(7);
        vm.expectEmit(true, false, false, true, address(e));
        emit Ping(1, 2);
        e.ping(1, 2);
        vm.startPrank(alice);
        assertEq(msg.sender == alice, false, "prank does not change test msg.sender");
        vm.stopPrank();
    }

    function test_dgtMath() public pure {
        // H window lot at $3.00/M dTok = $1.80 ; M window (30 d) = $1,296
        uint256 hLot = DGT.lotDTok(0, 1 hours);
        assertEq(hLot, 600_000, "H lot dTok");
        assertEq(DGT.notional(3_000_000, 1, hLot), 1_800_000, "H lot notional");
        uint256 mLot = DGT.lotDTok(0, 30 days);
        assertEq(DGT.notional(3_000_000, 1, mLot), 1_296_000_000, "M lot notional");
        // imbalance: total failure of 1 H lot at P_k = P_spot = $3 ⇒ A = max(0.45, 0.25) = 0.45 ⇒ pay = 0.6 × 0.45 = $0.27
        (uint256 pay, uint256 adder, uint256 ip) = DGT.imbalance(hLot, 3_000_000, 3_000_000, 1500, 250_000);
        assertEq(adder, 450_000, "adder");
        assertEq(ip, 450_000, "imbalance price");
        assertEq(pay, 270_000, "imbalance pay");
        assertEq(DGT.vwap(1_800_000, 1, hLot), 3_000_000, "vwap");
    }

    function testFuzz_bound(uint256 x) public pure {
        uint256 y = bound(x, 10, 20);
        assertTrue(y >= 10 && y <= 20, "bound range");
    }
}
